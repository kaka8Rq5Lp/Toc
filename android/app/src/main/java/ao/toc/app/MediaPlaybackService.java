package ao.toc.app;

import android.app.PendingIntent;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.Nullable;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.ResolvingDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/** Android playback engine hosted outside the Capacitor WebView. */
@UnstableApi
public class MediaPlaybackService extends MediaSessionService {
    static final String ACTION_PLAY = "ao.toc.app.action.PLAY";
    static final String ACTION_PAUSE = "ao.toc.app.action.PAUSE";
    static final String ACTION_NEXT = "ao.toc.app.action.NEXT";
    static final String ACTION_PREV = "ao.toc.app.action.PREV";

    private static final String DEFAULT_API_BASE = "https://toc-l8np.onrender.com";
    private static final String USER_AGENT =
        "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) "
            + "Chrome/120.0.0.0 Mobile Safari/537.36";
    private static final long STREAM_CACHE_TTL_MS = 20L * 60L * 1000L;
    private static final Pattern AUDIO_EXT = Pattern.compile(
        "\\.(mp3|m4a|aac|ogg|oga|wav|flac)([?#]|$)", Pattern.CASE_INSENSITIVE);
    private static final Pattern DIRECT_HOST = Pattern.compile(
        "supabase\\.co/storage/|r2\\.dev|backblazeb2\\.com|githubusercontent\\.com"
            + "|github\\.com/[^/]+/[^/]+/releases/download/", Pattern.CASE_INSENSITIVE);
    private static final Pattern NO_PROXY = Pattern.compile(
        "dzcdn|archive\\.org", Pattern.CASE_INSENSITIVE);
    private static final Pattern LID = Pattern.compile("[A-Za-z0-9_-]{1,100}");

    static volatile boolean userWantsPlay = false;
    static volatile boolean appHidden = false;
    static volatile String lastTitle = "TOC";
    static volatile String lastArtist = "";
    static volatile long lastPosition = 0L;
    static volatile boolean running = false;
    static volatile long playerPosition = 0L;
    static volatile long playerDuration = 0L;
    static volatile boolean playerIsPlaying = false;
    static volatile boolean playerIsReady = false;
    static volatile boolean playerFailed = false;
    static volatile String playerMediaId = "";
    static volatile String playerMediaUri = "";
    static volatile String playerArtworkUri = "";

    private static volatile int consecutiveErrors = 0;

    private ExoPlayer player;
    private MediaSession mediaSession;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ConcurrentHashMap<String, CachedUrl> streamCache = new ConcurrentHashMap<>();
    private final ResolvingDataSource.Resolver resolver = dataSpec -> resolveTocDataSpec(dataSpec);

    static boolean isRunning() { return running; }

    static void resetErrorStreak() { consecutiveErrors = 0; }

    /* Media3 promotes this service while playback is active. These methods
       remain for MainActivity's lifecycle hooks and never alter playback. */
    static void setAppHidden(android.content.Context context, boolean hidden) {
        appHidden = hidden;
    }

    static void ensureForeground(android.content.Context context) {
        /* MediaSessionService owns foreground promotion and its notification. */
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        consecutiveErrors = 0;

        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
            .setUserAgent(USER_AGENT)
            .setConnectTimeoutMs(20000)
            .setReadTimeoutMs(60000)
            .setAllowCrossProtocolRedirects(true);
        DataSource.Factory baseFactory = new DefaultDataSource.Factory(this, httpFactory);
        DataSource.Factory resolvingFactory = new ResolvingDataSource.Factory(baseFactory, resolver);
        /* Vários mp3 do catálogo não têm seek table (Xing/Info): sem isto o
           extrator marca o ficheiro como NÃO seeking e qualquer avanço/recuo
           da linha recomeça do 0:00. Constant-bitrate seeking torna-os seeking. */
        DefaultExtractorsFactory extractorsFactory = new DefaultExtractorsFactory();
        extractorsFactory.setConstantBitrateSeekingEnabled(true);
        DefaultMediaSourceFactory mediaSourceFactory = new DefaultMediaSourceFactory(this, extractorsFactory);
        mediaSourceFactory.setDataSourceFactory(resolvingFactory);

        player = new ExoPlayer.Builder(this)
            .setMediaSourceFactory(mediaSourceFactory)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build();
        player.setHandleAudioBecomingNoisy(true);
        /* Deixa o Android gerir foco de áudio, chamadas e outros players. */
        player.setAudioAttributes(
            new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .build(),
            true
        );
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                playerIsPlaying = player != null && player.isPlaying();
                playerIsReady = state == Player.STATE_READY || state == Player.STATE_ENDED;
                if (state == Player.STATE_READY) {
                    consecutiveErrors = 0;
                    playerFailed = false;
                } else if (state == Player.STATE_ENDED) {
                    /* fim da fila (repeat off): parar e deixar o play recomeçar do início */
                    userWantsPlay = false;
                    playerIsPlaying = false;
                    if (player != null) {
                        try { player.setPlayWhenReady(false); } catch (Exception ignored) {}
                    }
                }
                publishState();
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                playerIsPlaying = isPlaying;
                publishState();
            }

            @Override
            public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                userWantsPlay = playWhenReady;
                if (playWhenReady && player != null
                        && player.getPlaybackState() == Player.STATE_ENDED) {
                    playerFailed = false;
                    mainHandler.post(() -> {
                        try {
                            if (player == null || !player.getPlayWhenReady()) return;
                            if (player.getPlaybackState() != Player.STATE_ENDED) return;
                            player.seekTo(0L);
                        } catch (Exception ignored) {}
                    });
                }
                publishState();
            }

            @Override
            public void onMediaItemTransition(@Nullable MediaItem item, int reason) {
                if (item != null) {
                    CharSequence title = item.mediaMetadata.title;
                    CharSequence artist = item.mediaMetadata.artist;
                    if (title != null) lastTitle = title.toString();
                    if (artist != null) lastArtist = artist.toString();
                }
                playerFailed = false;
                publishState();
            }

            @Override
            public void onMediaMetadataChanged(MediaMetadata metadata) {
                /* durante a transição o getMediaMetadata() pode devolver ainda a
                   faixa ANTERIOR; aqui os metadados já são da faixa atual */
                if (metadata != null) {
                    if (metadata.title != null) lastTitle = metadata.title.toString();
                    if (metadata.artist != null) lastArtist = metadata.artist.toString();
                    if (metadata.artworkUri != null) playerArtworkUri = metadata.artworkUri.toString();
                }
                publishState();
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                handlePlaybackError();
            }
        });

        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openIntent = PendingIntent.getActivity(
            this, 1, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        mediaSession = new MediaSession.Builder(this, player)
            .setSessionActivity(openIntent)
            .build();
    }

    /** Erro numa faixa: salta automaticamente para a seguinte; só desiste no fim da fila. */
    private void handlePlaybackError() {
        consecutiveErrors++;
        ExoPlayer p = player;
        if (p == null) return;
        try {
            int count = p.getMediaItemCount();
            int current = p.getCurrentMediaItemIndex();
            int next = p.getNextMediaItemIndex();
            if (next == C.INDEX_UNSET || next == current) {
                if (count > 1 && current != C.INDEX_UNSET) {
                    int candidate = current + 1;
                    if (candidate >= count) {
                        candidate = p.getRepeatMode() == Player.REPEAT_MODE_ALL ? 0 : C.INDEX_UNSET;
                    }
                    next = candidate;
                } else {
                    next = C.INDEX_UNSET;
                }
            }
            if (next != C.INDEX_UNSET && next >= 0 && next < count && next != current
                    && consecutiveErrors <= 8) {
                playerFailed = false;
                userWantsPlay = true;
                final int target = next;
                mainHandler.post(() -> {
                    try {
                        if (player == null) return;
                        player.seekTo(target, 0L);
                        player.prepare();
                        player.play();
                    } catch (Exception ignored) {}
                });
                publishState();
                return;
            }
        } catch (Exception ignored) {}
        playerFailed = true;
        userWantsPlay = false;
        playerIsPlaying = false;
        try { p.pause(); } catch (Exception ignored) {}
        publishState();
    }

    @Nullable
    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return mediaSession;
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        if (player == null || !player.getPlayWhenReady()
                || player.getPlaybackState() == Player.STATE_ENDED
                || player.getPlaybackState() == Player.STATE_IDLE) {
            stopSelf();
        }
        /* During active playback Media3 keeps the session service alive. */
        super.onTaskRemoved(rootIntent);
    }

    private void publishState() {
        ExoPlayer p = player;
        if (p != null) {
            playerPosition = Math.max(0L, p.getCurrentPosition());
            long duration = p.getDuration();
            playerDuration = duration == C.TIME_UNSET ? 0L : Math.max(0L, duration);
            playerIsPlaying = p.isPlaying();
            playerIsReady = p.getPlaybackState() == Player.STATE_READY
                || p.getPlaybackState() == Player.STATE_ENDED;
            userWantsPlay = p.getPlayWhenReady();
            lastPosition = playerPosition;
            MediaItem item = p.getCurrentMediaItem();
            if (item != null) {
                playerMediaId = item.mediaId;
                if (item.localConfiguration != null && item.localConfiguration.uri != null) {
                    playerMediaUri = item.localConfiguration.uri.toString();
                }
            }
            /* item.mediaMetadata é estático do item atual; getMediaMetadata() pode
               ainda devolver a faixa ANTERIOR durante a transição (título velho). */
            MediaMetadata metadata = (item != null) ? item.mediaMetadata : p.getMediaMetadata();
            if (metadata != null) {
                if (metadata.title != null) lastTitle = metadata.title.toString();
                if (metadata.artist != null) lastArtist = metadata.artist.toString();
                if (metadata.artworkUri != null) playerArtworkUri = metadata.artworkUri.toString();
            }
        }
        TocMediaPlugin.emitPlaybackState(
            playerPosition, playerDuration, playerIsPlaying, playerIsReady,
            userWantsPlay, playerFailed
        );
    }

    /* ---------- resolução nativa de tocres:// (fila inteira vive no ExoPlayer) ---------- */

    private DataSpec resolveTocDataSpec(DataSpec dataSpec) throws IOException {
        Uri uri = dataSpec.uri;
        if (!"tocres".equalsIgnoreCase(uri.getScheme())) return dataSpec;
        String host = uri.getHost();
        if ("local".equals(host)) {
            String lid = uri.getQueryParameter("lid");
            if (lid == null || !LID.matcher(lid).matches()) {
                throw new IOException("Identificador local inválido");
            }
            File file = new File(new File(getFilesDir(), "toc-audio"), lid + ".audio");
            if (!file.isFile() || file.length() <= 0) {
                throw new IOException("Ficheiro local indisponível");
            }
            return dataSpec.buildUpon().setUri(Uri.fromFile(file)).build();
        }
        if ("stream".equals(host)) {
            String resolved = resolveTocStream(uri);
            if (resolved == null || resolved.isEmpty()) {
                throw new IOException("Sem áudio para esta faixa");
            }
            return dataSpec.buildUpon().setUri(Uri.parse(resolved)).build();
        }
        throw new IOException("URI de áudio desconhecida");
    }

    private String resolveTocStream(Uri uri) throws IOException {
        String base = trimBase(uri.getQueryParameter("base"));
        if (base.isEmpty()) base = DEFAULT_API_BASE;
        String raw = safe(uri.getQueryParameter("url")).trim();
        String title = safe(uri.getQueryParameter("title"));
        String artist = safe(uri.getQueryParameter("artist"));
        long dur = parseLong(uri.getQueryParameter("dur"));

        if (raw.isEmpty()) throw new IOException("Sem fonte de áudio");

        String cacheKey = "catalog-v2|" + base + "|" + raw + "|" + title + "|" + artist + "|" + dur;
        long now = System.currentTimeMillis();
        CachedUrl cached = streamCache.get(cacheKey);
        if (cached != null && cached.expiresAt > now) return cached.url;

        String endpoint = base + "/api/stream?url=" + enc(raw)
            + "&title=" + enc(title) + "&artist=" + enc(artist)
            + "&dur=" + dur + "&yt=1";
        JSONObject json = httpGetJson(endpoint);
        String resolved = "";
        if (json != null) {
            resolved = json.has("stream_url")
                ? json.optString("stream_url", "")
                : json.optString("url", "");
        }
        resolved = absoluteUrl(safe(resolved).trim(), base);
        if (resolved.isEmpty()) throw new IOException("Sem áudio para esta faixa");
        String out = proxify(resolved, base);
        if (out.isEmpty()) throw new IOException("Sem áudio para esta faixa");

        if (streamCache.size() > 300) streamCache.clear();
        streamCache.put(cacheKey, new CachedUrl(out, now + STREAM_CACHE_TTL_MS));
        return out;
    }

    private static JSONObject httpGetJson(String urlStr) throws IOException {
        HttpURLConnection conn = null;
        InputStream in = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(65000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("Accept", "application/json");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) throw new IOException("HTTP " + code);
            in = conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > 1024 * 1024) break;
                out.write(buf, 0, n);
            }
            return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("Resposta inválida do servidor de áudio", e);
        } finally {
            if (in != null) try { in.close(); } catch (Exception ignored) {}
            if (conn != null) conn.disconnect();
        }
    }

    private static boolean isDirectAudioUrl(String u) {
        if (u == null) return false;
        String s = u.trim();
        if (!(s.regionMatches(true, 0, "http://", 0, 7)
                || s.regionMatches(true, 0, "https://", 0, 8))) return false;
        if (AUDIO_EXT.matcher(s).find()) return true;
        return DIRECT_HOST.matcher(s).find();
    }

    private static String proxify(String su, String base) {
        if (su == null || su.isEmpty()) return "";
        String s = su.trim();
        if (isDirectAudioUrl(s)) return s;
        boolean http = s.regionMatches(true, 0, "http://", 0, 7)
            || s.regionMatches(true, 0, "https://", 0, 8);
        if (http && !NO_PROXY.matcher(s).find()) {
            if (s.startsWith(base + "/")) return s;
            return base + "/api/proxy-audio?url=" + enc(s);
        }
        return s;
    }

    private static String absoluteUrl(String value, String base) {
        if (value == null) return "";
        String s = value.trim();
        if (s.isEmpty()) return "";
        if (s.startsWith("//")) return "https:" + s;
        if (s.startsWith("/")) return base + s;
        if (s.regionMatches(true, 0, "http://", 0, 7)
                || s.regionMatches(true, 0, "https://", 0, 8)) return s;
        return base + "/" + s;
    }

    private static String trimBase(String value) {
        String s = safe(value).trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }

    private static String enc(String s) {
        try {
            return URLEncoder.encode(safe(s), "UTF-8").replace("+", "%20");
        } catch (Exception e) {
            return "";
        }
    }

    private static String safe(String s) { return s == null ? "" : s; }

    private static long parseLong(String s) {
        try { return Long.parseLong(safe(s).trim()); } catch (Exception e) { return 0L; }
    }

    private static final class CachedUrl {
        final String url;
        final long expiresAt;
        CachedUrl(String url, long expiresAt) {
            this.url = url;
            this.expiresAt = expiresAt;
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        userWantsPlay = false;
        consecutiveErrors = 0;
        streamCache.clear();
        if (mediaSession != null) {
            mediaSession.release();
            mediaSession = null;
        }
        if (player != null) {
            player.release();
            player = null;
        }
        super.onDestroy();
    }
}
