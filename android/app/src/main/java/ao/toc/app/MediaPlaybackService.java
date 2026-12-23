package ao.toc.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/**
 * Player Android em primeiro plano: o MediaPlayer vive aqui, independente da WebView.
 *
 * Estado central único e partilhado com o JS: userWantsPlay. Só o botão
 * play/pause do utilizador o muda. onPause/onStop/minimizar NÃO pausam a
 * música nem mudam estado: só garantem este foreground service mediaPlayback
 * ligado e a sessão/notificação refletem o estado do MediaPlayer.
 *
 * O watchdog atualiza o estado da sessão a partir do MediaPlayer nativo.
 */
public class MediaPlaybackService extends Service {
    static final String ACTION_UPDATE = "ao.toc.app.action.UPDATE";
    static final String ACTION_PLAY = "ao.toc.app.action.PLAY";
    static final String ACTION_PAUSE = "ao.toc.app.action.PAUSE";
    static final String ACTION_NEXT = "ao.toc.app.action.NEXT";
    static final String ACTION_PREV = "ao.toc.app.action.PREV";

    private static final String CHANNEL_ID = "toc_media";
    private static final int NOTIF_ID = 7331;
    private static final long WATCHDOG_MS = 3000L;

    /* Estado central único (JS -> plugin -> serviço). O serviço nunca o muda
       por minimizar, trocar de tarefa ou bloquear o ecrã. */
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

    private MediaSession session;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private boolean isForeground = false;
    private boolean lastNotifiedPlaying = false;
    private String title = "TOC";
    private String artist = "";
    private long positionMs = 0L;
    private MediaPlayer player;
    private AudioManager audioManager;
    private AudioManager.OnAudioFocusChangeListener focusListener;
    private boolean pausedForFocus = false;
    private boolean hasAudioFocus = false;
    private String mediaUrl = "";
    private final Handler positionHandler = new Handler(Looper.getMainLooper());
    private final Runnable positionTick = new Runnable() {
        @Override public void run() {
            publishPlayerState();
            positionHandler.postDelayed(this, 500L);
        }
    };

    private final Handler watchdog = new Handler(Looper.getMainLooper());
    private final Runnable watchdogTick = new Runnable() {
        @Override
        public void run() {
            try {
                if (userWantsPlay) {
                    /* ciclo de vida não muda estado: só garante FGS + locks + session playing */
                    goForeground();
                    /* O player vive neste serviço; não depende de executar JavaScript em segundo plano. */
                    publishPlayerState();
                } else {
                    setSessionPlaying(false);
                    stopSelf();
                }
            } catch (Exception ignored) {}
            watchdog.postDelayed(this, WATCHDOG_MS);
        }
    };

    static boolean isRunning() {
        return running;
    }

    /* app escondida/minimizada: NÃO muda userWantsPlay nem pausa nada; só garante serviço */
    static void setAppHidden(Context ctx, boolean hidden) {
        appHidden = hidden;
        if (hidden) ensureForeground(ctx);
    }

    /* garante foreground service mediaPlayback + locks + MediaSession playing se userWantsPlay */
    static void ensureForeground(Context ctx) {
        if (ctx == null || !userWantsPlay) return;
        try {
            Intent i = new Intent(ctx, MediaPlaybackService.class);
            i.setAction(ACTION_UPDATE);
            i.putExtra("title", lastTitle);
            i.putExtra("artist", lastArtist);
            i.putExtra("position", lastPosition);
            i.putExtra("userWantsPlay", true);
            if (!running && Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Exception ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;

        try {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Reprodução de música", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                ch.setSound(null, null);
                nm.createNotificationChannel(ch);
            }
        } catch (Exception ignored) {}

        try {
            session = new MediaSession(this, "TOC");
            session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
            Intent open = new Intent(this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            session.setSessionActivity(PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
            session.setCallback(new MediaSession.Callback() {
                @Override public void onPlay() { resumePlayer(); }
                @Override public void onPause() { pausePlayer(); }
                @Override public void onStop() { pausePlayer(); }
                @Override public void onSkipToNext() { TocMediaPlugin.dispatchAction(ACTION_NEXT); }
                @Override public void onSkipToPrevious() { TocMediaPlugin.dispatchAction(ACTION_PREV); }
                @Override public void onSeekTo(long pos) { seekPlayer(pos); }
            });
            session.setActive(true);
        } catch (Exception ignored) {}

        try {
            audioManager = (AudioManager) getSystemService(AUDIO_SERVICE);
            focusListener = change -> {
                if (change == AudioManager.AUDIOFOCUS_GAIN) {
                    if (pausedForFocus && userWantsPlay) { pausedForFocus = false; resumePlayer(); }
                } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                    if (player != null && playerIsPlaying) { pausedForFocus = true; try { player.pause(); } catch (Exception ignored) {} playerIsPlaying = false; publishPlayerState(); }
                } else if (change == AudioManager.AUDIOFOCUS_LOSS) {
                    pausedForFocus = false;
                    pausePlayer();
                }
            };
        } catch (Exception ignored) {}

        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TOC:media");
                wakeLock.setReferenceCounted(false);
            }
        } catch (Exception ignored) {}

        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "TOC:wifi");
                wifiLock.setReferenceCounted(false);
            }
        } catch (Exception ignored) {}

        watchdog.postDelayed(watchdogTick, WATCHDOG_MS);
        positionHandler.post(positionTick);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;

        if (ACTION_UPDATE.equals(action)) {
            /* estado vindo do player-bridge: userWantsPlay explícito (nunca forçar true) */
            boolean wants = intent.getBooleanExtra("userWantsPlay", true);
            userWantsPlay = wants;
            String t = intent.getStringExtra("title");
            String a = intent.getStringExtra("artist");
            String uri = intent.getStringExtra("mediaUrl");
            if (t != null && t.length() > 0) title = t;
            if (a != null) artist = a;
            positionMs = intent.getLongExtra("position", 0L);
            lastTitle = title;
            lastArtist = artist;
            lastPosition = positionMs;
            if (!wants) {
                setSessionPlaying(false);
                try { stopForeground(true); } catch (Exception ignored) {}
                stopSelf();
                return START_NOT_STICKY;
            }
            if (uri != null && uri.length() > 0 && (!uri.equals(mediaUrl) || playerFailed || player == null)) {
                preparePlayer(uri, positionMs);
            }
            goForeground();
            if (playerIsReady) resumePlayer();
            setSessionPlaying(playerIsPlaying);
            return START_NOT_STICKY;
        }

        if ("ao.toc.app.action.SEEK".equals(action)) {
            seekPlayer(intent.getLongExtra("position", 0L));
            return START_NOT_STICKY;
        }

        if (action != null) {
            /* botões: notificação / lockscreen / fones → player no WebView */
            boolean isPause = ACTION_PAUSE.equals(action);
            if (ACTION_PLAY.equals(action)) userWantsPlay = true;
            else if (isPause) userWantsPlay = false;
            if (ACTION_PLAY.equals(action)) { resumePlayer(); }
            else if (isPause) { pausePlayer(); }
            else TocMediaPlugin.dispatchAction(action);
            if (isPause) {
                /* pausa explícita = serviço para (o JS confirma via update(false)) */
                setSessionPlaying(false);
                try { stopForeground(true); } catch (Exception ignored) {}
                stopSelf();
            }
            return START_NOT_STICKY;
        }

        /* restart pelo sistema sem estado: morre limpo (o player volta a ligar) */
        stopSelf();
        return START_NOT_STICKY;
    }

    private void preparePlayer(String uri, long startAtMs) {
        releasePlayer();
        mediaUrl = uri;
        playerIsReady = false;
        playerIsPlaying = false;
        playerFailed = false;
        playerPosition = Math.max(0L, startAtMs);
        playerDuration = 0L;
        try {
            player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build());
            player.setOnPreparedListener(mp -> {
                playerIsReady = true;
                playerDuration = Math.max(0, mp.getDuration());
                if (startAtMs > 0) mp.seekTo((int) Math.min(startAtMs, playerDuration));
                if (userWantsPlay) resumePlayer();
                publishPlayerState();
            });
            player.setOnCompletionListener(mp -> {
                playerIsPlaying = false;
                playerPosition = playerDuration;
                publishPlayerState();
                TocMediaPlugin.dispatchAction(ACTION_NEXT);
            });
            player.setOnErrorListener((mp, what, extra) -> {
                playerIsPlaying = false;
                playerIsReady = false;
                playerFailed = true;
                userWantsPlay = false;
                publishPlayerState();
                return true;
            });
            if (uri.startsWith("file://")) player.setDataSource(android.net.Uri.parse(uri).getPath());
            else player.setDataSource(uri);
            player.prepareAsync();
        } catch (Exception e) {
            playerIsReady = false;
            playerIsPlaying = false;
            playerFailed = true;
            userWantsPlay = false;
            publishPlayerState();
            releasePlayer();
        }
    }

    private void resumePlayer() {
        userWantsPlay = true;
        goForeground();
        try {
            if (audioManager != null && !hasAudioFocus) {
                int result = audioManager.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
                hasAudioFocus = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
                if (!hasAudioFocus) { publishPlayerState(); return; }
            }
        } catch (Exception ignored) {}
        try { if (player != null && playerIsReady && !player.isPlaying()) player.start(); } catch (Exception ignored) {}
        publishPlayerState();
    }

    private void pausePlayer() {
        userWantsPlay = false;
        try { if (player != null && player.isPlaying()) player.pause(); } catch (Exception ignored) {}
        playerIsPlaying = false;
        pausedForFocus = false;
        try { if (audioManager != null && hasAudioFocus) audioManager.abandonAudioFocus(focusListener); } catch (Exception ignored) {}
        hasAudioFocus = false;
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) {}
        publishPlayerState();
    }

    private void seekPlayer(long position) {
        long p = Math.max(0L, position);
        try {
            if (player != null && playerIsReady) {
                player.seekTo((int) Math.min(p, playerDuration > 0 ? playerDuration : Integer.MAX_VALUE));
                playerPosition = player.getCurrentPosition();
            }
        } catch (Exception ignored) {}
        publishPlayerState();
    }

    private void publishPlayerState() {
        try {
            if (player != null && playerIsReady) {
                playerPosition = Math.max(0L, player.getCurrentPosition());
                playerDuration = Math.max(0L, player.getDuration());
                playerIsPlaying = player.isPlaying();
                positionMs = playerPosition;
            }
        } catch (Exception ignored) {}
        setSessionPlaying(playerIsPlaying);
        if (isForeground && lastNotifiedPlaying != playerIsPlaying) {
            try {
                NotificationManager nm = getSystemService(NotificationManager.class);
                if (nm != null) nm.notify(NOTIF_ID, buildNotification());
            } catch (Exception ignored) {}
            lastNotifiedPlaying = playerIsPlaying;
        }
        TocMediaPlugin.emitPlaybackState(playerPosition, playerDuration, playerIsPlaying, playerIsReady, userWantsPlay, playerFailed);
    }

    private void releasePlayer() {
        try { if (player != null) { player.reset(); player.release(); } } catch (Exception ignored) {}
        player = null;
        playerIsReady = false;
        playerIsPlaying = false;
    }

    private void goForeground() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire();
            if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
        } catch (Exception ignored) {}

        Notification n = buildNotification();
        try {
            if (!isForeground) {
                if (Build.VERSION.SDK_INT >= 29) {
                    startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                } else {
                    startForeground(NOTIF_ID, n);
                }
                isForeground = true;
            } else {
                NotificationManager nm = getSystemService(NotificationManager.class);
                if (nm != null) nm.notify(NOTIF_ID, n);
            }
        } catch (Exception ignored) {}
        lastNotifiedPlaying = playerIsPlaying;
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(this, 2, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent toggle = new Intent(this, MediaPlaybackService.class);
        toggle.setAction(playerIsPlaying ? ACTION_PAUSE : ACTION_PLAY);
        PendingIntent togglePi = PendingIntent.getForegroundService(this, 3, toggle, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent prev = new Intent(this, MediaPlaybackService.class);
        prev.setAction(ACTION_PREV);
        PendingIntent prevPi = PendingIntent.getForegroundService(this, 4, prev, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent next = new Intent(this, MediaPlaybackService.class);
        next.setAction(ACTION_NEXT);
        PendingIntent nextPi = PendingIntent.getForegroundService(this, 5, next, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        try {
            return new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(title)
                .setContentText(artist.length() > 0 ? artist : "A tocar em segundo plano")
                .setContentIntent(openPi)
                .setOngoing(true)
                .setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOnlyAlertOnce(true)
                .addAction(android.R.drawable.ic_media_previous, "Anterior", prevPi)
                .addAction(playerIsPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                    playerIsPlaying ? "Pausar" : "Reproduzir", togglePi)
                .addAction(android.R.drawable.ic_media_next, "Próxima", nextPi)
                .setStyle(new Notification.MediaStyle()
                    .setMediaSession(session != null ? session.getSessionToken() : null)
                    .setShowActionsInCompactView(0, 1, 2))
                .build();
        } catch (Exception e) {
            return new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(title)
                .setContentIntent(openPi)
                .setOngoing(true)
                .build();
        }
    }

    private void setSessionPlaying(boolean playing) {
        try {
            if (session == null) return;
            long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE |
                PlaybackState.ACTION_STOP | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS |
                PlaybackState.ACTION_SEEK_TO;
            PlaybackState state = new PlaybackState.Builder()
                .setActions(actions)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                    Math.max(0L, positionMs), playing ? 1.0f : 0.0f)
                .build();
            session.setPlaybackState(state);
            session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .build());
        } catch (Exception ignored) {}
    }

    @Override
    public void onDestroy() {
        running = false;
        try { watchdog.removeCallbacksAndMessages(null); } catch (Exception ignored) {}
        try { positionHandler.removeCallbacksAndMessages(null); } catch (Exception ignored) {}
        releasePlayer();
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) {}
        try { if (session != null) { session.setActive(false); session.release(); session = null; } } catch (Exception ignored) {}
        try { if (audioManager != null && hasAudioFocus) audioManager.abandonAudioFocus(focusListener); } catch (Exception ignored) {}
        hasAudioFocus = false;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
