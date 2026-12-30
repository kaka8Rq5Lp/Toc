package ao.toc.app;

import android.content.Context;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.Bridge;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import com.getcapacitor.JSObject;
import com.google.common.util.concurrent.ListenableFuture;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import java.io.File;
import java.io.FileOutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;

/**
 * Ponte entre o player-bridge (JS) e o MediaPlaybackService.
 *
 * JS → nativo: metadados, URL/fonte, posição e ficheiros locais → player no serviço.
 * Nativo → JS: estado/posição do player e comandos de fila que continuam no motor JS.
 */
@CapacitorPlugin(name = "TocMedia")
public class TocMediaPlugin extends Plugin {

    private static TocMediaPlugin instance;
    private static final Map<String, FileOutputStream> localWrites = new HashMap<>();
    private static final Object controllerLock = new Object();
    private static volatile MediaController mediaController;
    private static ListenableFuture<MediaController> controllerFuture;
    private static boolean controllerListenerAttached = false;
    private static final Executor MAIN_EXECUTOR = command ->
        new Handler(Looper.getMainLooper()).post(command);

    private interface ControllerAction { void run(MediaController controller); }

    /* PluginCall.getLong é ESTRITO: só devolve valores que já sejam Long.
       Os números vindos do JS chegam pela ponte como Integer/Double, por isso
       getLong devolvia SEMPRE o default (0) — o seek fazia seekTo(0) e a
       música recomeçava do zero. getDouble converte qualquer tipo numérico. */
    private static long getLongSafe(PluginCall call, String key, long fallback) {
        Double d = call.getDouble(key, null);
        if (d != null) return d.longValue();
        Long l = call.getLong(key, null);
        return l != null ? l : fallback;
    }

    private static void runOnMain(Runnable runnable) {
        if (Looper.myLooper() == Looper.getMainLooper()) runnable.run();
        else MAIN_EXECUTOR.execute(runnable);
    }

    private static void runControllerAction(PluginCall call, ControllerAction action, MediaController controller) {
        try {
            action.run(controller);
        } catch (Exception e) {
            try { call.reject("TocMedia: player nativo indisponível"); } catch (Exception ignored) {}
        }
    }

    private void withController(PluginCall call, ControllerAction action) {
        try {
            Context ctx = getContext();
            if (ctx == null) { call.reject("TocMedia: sem contexto"); return; }
            ListenableFuture<MediaController> future;
            synchronized (controllerLock) {
                if (mediaController != null) {
                    MediaController current = mediaController;
                    MAIN_EXECUTOR.execute(() -> runControllerAction(call, action, current));
                    return;
                }
                if (controllerFuture == null) {
                    Context appCtx = ctx.getApplicationContext() != null ? ctx.getApplicationContext() : ctx;
                    SessionToken token = new SessionToken(appCtx,
                        new ComponentName(appCtx, MediaPlaybackService.class));
                    /* A main thread é a application thread do controller: os métodos do
                       MediaController (chamados via MAIN_EXECUTOR) e os callbacks do
                       Player.Listener correm todos no looper principal. Criar o builder na
                       thread de plugins do Capacitor sem isto prende-o ao looper errado e
                       todas as chamadas lançam IllegalStateException ("wrong thread"). */
                    controllerFuture = new MediaController.Builder(appCtx, token)
                        .setApplicationLooper(Looper.getMainLooper())
                        .buildAsync();
                }
                future = controllerFuture;
            }
            future.addListener(() -> {
                MediaController current;
                try {
                    current = future.get();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    synchronized (controllerLock) { if (controllerFuture == future) controllerFuture = null; }
                    try { call.reject("TocMedia: ligação ao player interrompida"); } catch (Exception ignored) {}
                    return;
                } catch (ExecutionException | RuntimeException e) {
                    synchronized (controllerLock) { if (controllerFuture == future) controllerFuture = null; }
                    try { call.reject("TocMedia: player nativo indisponível"); } catch (Exception ignored) {}
                    return;
                }
                synchronized (controllerLock) {
                    mediaController = current;
                    if (!controllerListenerAttached) {
                        controllerListenerAttached = true;
                        try {
                            current.addListener(new Player.Listener() {
                                @Override public void onEvents(Player player, Player.Events events) {
                                    try { syncControllerState(player, true); } catch (Exception ignored) {}
                                }
                            });
                        } catch (Exception e) {
                            controllerListenerAttached = false;
                        }
                    }
                }
                runControllerAction(call, action, current);
            }, MAIN_EXECUTOR);
        } catch (Exception e) {
            try { call.reject("TocMedia: player nativo indisponível"); } catch (Exception ignored) {}
        }
    }

    private static void syncControllerState(Player player, boolean emit) {
        if (player == null) return;
        MediaPlaybackService.userWantsPlay = player.getPlayWhenReady();
        MediaPlaybackService.playerIsPlaying = player.isPlaying();
        int state = player.getPlaybackState();
        MediaPlaybackService.playerIsReady = state == Player.STATE_READY || state == Player.STATE_ENDED;
        MediaPlaybackService.playerPosition = Math.max(0L, player.getCurrentPosition());
        long duration = player.getDuration();
        MediaPlaybackService.playerDuration = duration == C.TIME_UNSET ? 0L : Math.max(0L, duration);
        MediaPlaybackService.lastPosition = MediaPlaybackService.playerPosition;
        MediaItem currentItem = player.getCurrentMediaItem();
        if (currentItem != null) {
            MediaPlaybackService.playerMediaId = currentItem.mediaId;
            if (currentItem.localConfiguration != null && currentItem.localConfiguration.uri != null) {
                MediaPlaybackService.playerMediaUri = currentItem.localConfiguration.uri.toString();
            }
        }
        /* item.mediaMetadata é estático do item atual; getMediaMetadata() pode
           ainda devolver a faixa ANTERIOR durante a transição (título velho). */
        MediaMetadata metadata = (currentItem != null) ? currentItem.mediaMetadata : player.getMediaMetadata();
        if (metadata != null) {
            MediaPlaybackService.lastTitle = metadata.title != null ? metadata.title.toString() : "TOC";
            MediaPlaybackService.lastArtist = metadata.artist != null ? metadata.artist.toString() : "";
            MediaPlaybackService.playerArtworkUri = metadata.artworkUri != null ? metadata.artworkUri.toString() : "";
        }
        if (emit) {
            emitPlaybackState(MediaPlaybackService.playerPosition, MediaPlaybackService.playerDuration,
                MediaPlaybackService.playerIsPlaying, MediaPlaybackService.playerIsReady,
                MediaPlaybackService.userWantsPlay, MediaPlaybackService.playerFailed);
        }
    }

    @Override
    public void load() {
        instance = this;
    }

    @PluginMethod
    public void update(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("TocMedia: sem contexto");
            return;
        }

        String title = call.getString("title", "TOC");
        String artist = call.getString("artist", "");
        String cover = call.getString("cover", "");
        if (title == null) title = "TOC";
        if (artist == null) artist = "";
        if (cover == null) cover = "";

        /* Só metadados: a reprodução é controlada por setPlaylist/resume/pause.
           Um sync de UI nunca pode pausar nem mudar a intenção do player. */
        MediaPlaybackService.lastTitle = title;
        MediaPlaybackService.lastArtist = artist;
        MediaPlaybackService.playerArtworkUri = cover;
        call.resolve();
    }

    /** Fila completa + índice + posição + modos: o ExoPlayer passa a ser dono da fila. */
    @PluginMethod
    public void setPlaylist(PluginCall call) {
        com.getcapacitor.JSArray entries = call.getArray("items");
        if (entries == null || entries.length() == 0) {
            call.reject("TocMedia: fila vazia");
            return;
        }
        int startIndex = Math.max(0, call.getInt("startIndex", 0));
        long positionMs = Math.max(0L, getLongSafe(call, "positionMs", 0L));
        boolean play = call.getBoolean("play", false);
        int repeatMode = Math.max(Player.REPEAT_MODE_OFF, Math.min(Player.REPEAT_MODE_ALL,
            call.getInt("repeatMode", Player.REPEAT_MODE_OFF)));
        boolean shuffle = call.getBoolean("shuffle", false);
        try {
            java.util.ArrayList<MediaItem> items = new java.util.ArrayList<>();
            for (int i = 0; i < entries.length(); i++) {
                org.json.JSONObject entry = entries.getJSONObject(i);
                String uri = entry.optString("uri", "");
                if (uri.isEmpty()) continue;
                Uri source = Uri.parse(uri);
                if (source.getScheme() == null) source = Uri.fromFile(new File(uri));
                MediaMetadata.Builder metadata = new MediaMetadata.Builder()
                    .setTitle(entry.optString("title", "TOC"))
                    .setArtist(entry.optString("artist", ""));
                String cover = entry.optString("cover", "");
                if (!cover.isEmpty()) {
                    Uri artwork = Uri.parse(cover);
                    if (artwork.getScheme() != null) metadata.setArtworkUri(artwork);
                }
                items.add(new MediaItem.Builder()
                    .setMediaId(entry.optString("mediaId", "toc:" + i))
                    .setUri(source)
                    .setMediaMetadata(metadata.build())
                    .build());
            }
            if (items.isEmpty()) {
                call.reject("TocMedia: fila inválida");
                return;
            }
            if (startIndex >= items.size()) startIndex = items.size() - 1;
            final int start = startIndex;
            MediaPlaybackService.resetErrorStreak();
            withController(call, controller -> {
                try {
                    controller.pause();
                    controller.setRepeatMode(repeatMode);
                    controller.setShuffleModeEnabled(shuffle);
                    controller.setMediaItems(items, start, positionMs);
                    controller.prepare();
                    if (play) controller.play();
                    call.resolve();
                } catch (Exception e) {
                    call.reject("TocMedia: não foi possível carregar a fila");
                }
            });
        } catch (Exception e) {
            call.reject("TocMedia: fila inválida");
        }
    }

    /** Retoma da posição actual; se a faixa/fila terminou (ENDED), recomeça do início. */
    @PluginMethod
    public void resume(PluginCall call) {
        MediaPlaybackService.userWantsPlay = true;
        MediaPlaybackService.playerFailed = false;
        withController(call, controller -> {
            try {
                int state = controller.getPlaybackState();
                if (state == Player.STATE_ENDED) {
                    controller.seekTo(0L);
                } else if (state == Player.STATE_IDLE) {
                    controller.prepare();
                }
                controller.play();
                call.resolve();
            } catch (Exception e) {
                call.reject("TocMedia: não foi possível retomar");
            }
        });
    }

    @PluginMethod
    public void next(PluginCall call) {
        withController(call, controller -> {
            try {
                controller.seekToNext();
                controller.play();
            } catch (Exception ignored) {}
            call.resolve();
        });
    }

    @PluginMethod
    public void prev(PluginCall call) {
        withController(call, controller -> {
            try { controller.seekToPrevious(); } catch (Exception ignored) {}
            call.resolve();
        });
    }

    /** Devolve o caminho do ficheiro local já importado, ou vazio se ainda falta importar. */
    @PluginMethod
    public void getLocalUri(PluginCall call) {
        Context ctx = getContext();
        String lid = call.getString("lid", "");
        if (ctx == null || lid == null || !lid.matches("[A-Za-z0-9_-]{1,100}")) {
            call.reject("TocMedia: lid inválido");
            return;
        }
        File file = new File(new File(ctx.getFilesDir(), "toc-audio"), lid + ".audio");
        JSObject result = new JSObject();
        result.put("uri", (file.isFile() && file.length() > 0) ? file.getAbsolutePath() : "");
        call.resolve(result);
    }

    /** Entrega uma fonte reproduzível ao player nativo, que continua vivo sem a WebView. */
    @PluginMethod
    public void play(PluginCall call) {
        String uri = call.getString("uri", "");
        if (uri == null || uri.length() == 0) { call.reject("TocMedia: fonte vazia"); return; }
        String title = call.getString("title", "TOC");
        String artist = call.getString("artist", "");
        String cover = call.getString("cover", "");
        String mediaId = call.getString("mediaId", "");
        long position = Math.max(0L, getLongSafe(call, "position", 0L));
        int repeatMode = Math.max(Player.REPEAT_MODE_OFF, Math.min(Player.REPEAT_MODE_ALL,
            call.getInt("repeatMode", Player.REPEAT_MODE_OFF)));
        boolean shuffle = call.getBoolean("shuffle", false);
        MediaPlaybackService.playerFailed = false;
        MediaPlaybackService.userWantsPlay = true;
        MediaPlaybackService.lastTitle = title;
        MediaPlaybackService.lastArtist = artist;
        MediaPlaybackService.lastPosition = position;
        withController(call, controller -> {
            Uri source = Uri.parse(uri);
            if (source.getScheme() == null) source = Uri.fromFile(new File(uri));
            MediaMetadata.Builder metadata = new MediaMetadata.Builder()
                .setTitle(title == null ? "TOC" : title)
                .setArtist(artist == null ? "" : artist);
            if (cover != null && !cover.isEmpty()) {
                Uri artwork = Uri.parse(cover);
                if (artwork.getScheme() != null) metadata.setArtworkUri(artwork);
            }
            MediaItem item = new MediaItem.Builder()
                .setMediaId(mediaId == null || mediaId.isEmpty() ? "toc:" + System.nanoTime() : mediaId)
                .setUri(source)
                .setMediaMetadata(metadata.build())
                .build();
            controller.setRepeatMode(repeatMode);
            controller.setShuffleModeEnabled(shuffle);
            controller.setMediaItem(item, position);
            controller.prepare();
            controller.play();
            call.resolve();
        });
    }

    @PluginMethod
    public void appendQueue(PluginCall call) {
        com.getcapacitor.JSArray entries = call.getArray("items");
        if (entries == null || entries.length() == 0) { call.resolve(); return; }
        withController(call, controller -> {
            java.util.ArrayList<MediaItem> items = new java.util.ArrayList<>();
            try {
                for (int i = 0; i < entries.length(); i++) {
                    org.json.JSONObject entry = entries.getJSONObject(i);
                    String uri = entry.optString("uri", "");
                    if (uri.isEmpty()) continue;
                    Uri source = Uri.parse(uri);
                    if (source.getScheme() == null) source = Uri.fromFile(new File(uri));
                    MediaMetadata.Builder metadata = new MediaMetadata.Builder()
                        .setTitle(entry.optString("title", "TOC"))
                        .setArtist(entry.optString("artist", ""));
                    String cover = entry.optString("cover", "");
                    if (!cover.isEmpty()) {
                        Uri artwork = Uri.parse(cover);
                        if (artwork.getScheme() != null) metadata.setArtworkUri(artwork);
                    }
                    items.add(new MediaItem.Builder()
                        .setMediaId(entry.optString("mediaId", "toc:" + i))
                        .setUri(source)
                        .setMediaMetadata(metadata.build())
                        .build());
                }
                if (!items.isEmpty()) controller.addMediaItems(items);
                call.resolve();
            } catch (Exception e) {
                call.reject("TocMedia: fila inválida");
            }
        });
    }

    @PluginMethod
    public void setModes(PluginCall call) {
        int repeatMode = Math.max(Player.REPEAT_MODE_OFF, Math.min(Player.REPEAT_MODE_ALL,
            call.getInt("repeatMode", Player.REPEAT_MODE_OFF)));
        boolean shuffle = call.getBoolean("shuffle", false);
        MediaController current = mediaController;
        if (current != null) MAIN_EXECUTOR.execute(() -> {
            try {
                current.setRepeatMode(repeatMode);
                current.setShuffleModeEnabled(shuffle);
            } catch (Exception ignored) {}
        });
        call.resolve();
    }

    @PluginMethod
    public void pause(PluginCall call) {
        MediaPlaybackService.userWantsPlay = false;
        MediaController current = mediaController;
        if (current != null) MAIN_EXECUTOR.execute(() -> {
            try { current.pause(); } catch (Exception ignored) {}
        });
        call.resolve();
    }

    @PluginMethod
    public void seek(PluginCall call) {
        long position = Math.max(0L, getLongSafe(call, "position", 0L));
        MediaController current = mediaController;
        if (current != null) MAIN_EXECUTOR.execute(() -> {
            try { current.seekTo(position); } catch (Exception ignored) {}
        });
        call.resolve();
    }

    @PluginMethod
    public void getState(PluginCall call) {
        withController(call, controller -> {
            /* posição ao vivo: o MediaController extrapola o tempo decorrido
               desde o último evento, mantendo a barra de progresso real. */
            syncControllerState(controller, false);
            JSObject state = new JSObject();
            state.put("position", MediaPlaybackService.playerPosition);
            state.put("duration", MediaPlaybackService.playerDuration);
            state.put("playing", MediaPlaybackService.playerIsPlaying);
            state.put("ready", MediaPlaybackService.playerIsReady);
            state.put("userWantsPlay", MediaPlaybackService.userWantsPlay);
            state.put("failed", MediaPlaybackService.playerFailed);
            state.put("mediaId", MediaPlaybackService.playerMediaId);
            state.put("mediaUri", MediaPlaybackService.playerMediaUri);
            state.put("title", MediaPlaybackService.lastTitle);
            state.put("artist", MediaPlaybackService.lastArtist);
            state.put("cover", MediaPlaybackService.playerArtworkUri);
            call.resolve(state);
        });
    }

    /** Recebe ficheiros locais do IndexedDB por blocos e grava-os em storage privado Android. */
    @PluginMethod
    public synchronized void writeLocalChunk(PluginCall call) {
        Context ctx = getContext();
        String lid = call.getString("lid", "");
        String chunk = call.getString("chunk", "");
        boolean first = call.getBoolean("first", false);
        boolean last = call.getBoolean("last", false);
        if (ctx == null || lid == null || !lid.matches("[A-Za-z0-9_-]{1,100}")) { call.reject("TocMedia: lid inválido"); return; }
        try {
            File dir = new File(ctx.getFilesDir(), "toc-audio");
            if (!dir.exists() && !dir.mkdirs()) throw new Exception("não foi possível criar pasta de áudio");
            File file = new File(dir, lid + ".audio");
            FileOutputStream out = localWrites.get(lid);
            if (first) {
                if (out != null) try { out.close(); } catch (Exception ignored) {}
                out = new FileOutputStream(file, false);
                localWrites.put(lid, out);
            }
            if (out == null) throw new Exception("bloco inicial em falta");
            byte[] bytes = Base64.decode(chunk, Base64.DEFAULT);
            out.write(bytes);
            if (last) { out.flush(); out.close(); localWrites.remove(lid); }
            JSObject result = new JSObject();
            if (last) result.put("uri", file.getAbsolutePath());
            call.resolve(result);
        } catch (Exception e) { localWrites.remove(lid); call.reject("TocMedia: " + e.getMessage()); }
    }

    @PluginMethod
    public void deleteLocal(PluginCall call) {
        Context ctx = getContext();
        String lid = call.getString("lid", "");
        if (ctx == null || lid == null || !lid.matches("[A-Za-z0-9_-]{1,100}")) { call.reject("TocMedia: lid inválido"); return; }
        try {
            FileOutputStream out = localWrites.remove(lid);
            if (out != null) try { out.close(); } catch (Exception ignored) {}
            new File(new File(ctx.getFilesDir(), "toc-audio"), lid + ".audio").delete();
            call.resolve();
        }
        catch (Exception e) { call.reject("TocMedia: " + e.getMessage()); }
    }

    static void emitPlaybackState(long position, long duration, boolean playing, boolean ready, boolean userWantsPlay, boolean failed) {
        TocMediaPlugin p = instance;
        if (p == null) return;
        JSObject state = new JSObject();
        state.put("position", position);
        state.put("duration", duration);
        state.put("playing", playing);
        state.put("ready", ready);
        state.put("userWantsPlay", userWantsPlay);
        state.put("failed", failed);
        state.put("mediaId", MediaPlaybackService.playerMediaId);
        state.put("mediaUri", MediaPlaybackService.playerMediaUri);
        state.put("title", MediaPlaybackService.lastTitle);
        state.put("artist", MediaPlaybackService.lastArtist);
        state.put("cover", MediaPlaybackService.playerArtworkUri);
        try { p.notifyListeners("nativePlaybackState", state); } catch (Exception ignored) {}
    }

    /** Botão pressionado no nativo (notificação/fones/lockscreen) → JS do player. */
    static void dispatchAction(final String action) {
        final TocMediaPlugin p = instance;
        if (p == null) return;
        final String js;
        if (MediaPlaybackService.ACTION_NEXT.equals(action)) {
            js = "window.__tocMedia&&window.__tocMedia.next&&window.__tocMedia.next()";
        } else if (MediaPlaybackService.ACTION_PREV.equals(action)) {
            js = "window.__tocMedia&&window.__tocMedia.prev&&window.__tocMedia.prev()";
        } else if (MediaPlaybackService.ACTION_PLAY.equals(action)) {
            js = "window.__tocMedia&&window.__tocMedia.play&&window.__tocMedia.play()";
        } else {
            js = "window.__tocMedia&&window.__tocMedia.pause&&window.__tocMedia.pause()";
        }
        try {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Bridge b = p.getBridge();
                        if (b != null && b.getWebView() != null) {
                            b.getWebView().evaluateJavascript(js, null);
                        }
                    } catch (Exception ignored) {}
                }
            });
        } catch (Exception ignored) {}
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (this) {
            for (FileOutputStream out : localWrites.values()) try { out.close(); } catch (Exception ignored) {}
            localWrites.clear();
        }
        if (instance == this) instance = null;
        ListenableFuture<MediaController> future;
        synchronized (controllerLock) {
            future = controllerFuture;
            controllerFuture = null;
            mediaController = null;
            controllerListenerAttached = false;
        }
        if (future != null) {
            runOnMain(() -> {
                try { MediaController.releaseFuture(future); } catch (Exception ignored) {}
            });
        }
        super.handleOnDestroy();
    }
}
