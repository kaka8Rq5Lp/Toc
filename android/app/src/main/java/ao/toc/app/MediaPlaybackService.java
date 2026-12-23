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
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Serviço em primeiro plano (foregroundServiceType = mediaPlayback).
 *
 * Sem um serviço destes, o Android mete a app em "cached" assim que o utilizador
 * minimiza, congela o processo (cached app freezer) e o áudio da WebView morre.
 * Com o serviço a app fica em foreground: o processo continua, os timers JS do
 * player (bgKeepAlive) continuam e a música toca até o utilizador mandar parar.
 *
 * Vive só enquanto a faixa toca — o player-bridge chama o plugin TocMedia com
 * playing=true/false e o serviço arranca/para. Leva wake lock + wifi lock para
 * o stream não adormecer com o ecrã apagado.
 */
public class MediaPlaybackService extends Service {
    static final String ACTION_UPDATE = "ao.toc.app.action.UPDATE";
    static final String ACTION_PLAY = "ao.toc.app.action.PLAY";
    static final String ACTION_PAUSE = "ao.toc.app.action.PAUSE";
    static final String ACTION_NEXT = "ao.toc.app.action.NEXT";
    static final String ACTION_PREV = "ao.toc.app.action.PREV";

    private static final String CHANNEL_ID = "toc_media";
    private static final int NOTIF_ID = 7331;

    private MediaSession session;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private boolean isForeground = false;
    private String title = "TOC";
    private String artist = "";
    private long positionMs = 0L;

    @Override
    public void onCreate() {
        super.onCreate();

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
                @Override public void onPlay() { TocMediaPlugin.dispatchAction(ACTION_PLAY); }
                @Override public void onPause() { TocMediaPlugin.dispatchAction(ACTION_PAUSE); }
                @Override public void onStop() { TocMediaPlugin.dispatchAction(ACTION_PAUSE); }
                @Override public void onSkipToNext() { TocMediaPlugin.dispatchAction(ACTION_NEXT); }
                @Override public void onSkipToPrevious() { TocMediaPlugin.dispatchAction(ACTION_PREV); }
            });
            session.setActive(true);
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
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;

        if (ACTION_UPDATE.equals(action)) {
            /* estado vindo do player-bridge: nova faixa a tocar */
            String t = intent.getStringExtra("title");
            String a = intent.getStringExtra("artist");
            if (t != null && t.length() > 0) title = t;
            if (a != null) artist = a;
            positionMs = intent.getLongExtra("position", 0L);
            goForeground();
            setSessionPlaying(true);
            return START_NOT_STICKY;
        }

        if (action != null) {
            /* botões: notificação / lockscreen / fones → player no WebView */
            goForeground();
            TocMediaPlugin.dispatchAction(action);
            return START_NOT_STICKY;
        }

        /* restart pelo sistema sem estado: morre limpo (o player volta a ligar) */
        stopSelf();
        return START_NOT_STICKY;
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
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(this, 2, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent pause = new Intent(this, MediaPlaybackService.class);
        pause.setAction(ACTION_PAUSE);
        PendingIntent pausePi = PendingIntent.getForegroundService(this, 3, pause, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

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
                .addAction(android.R.drawable.ic_media_pause, "Pausar", pausePi)
                .setStyle(new Notification.MediaStyle()
                    .setMediaSession(session != null ? session.getSessionToken() : null)
                    .setShowActionsInCompactView(0))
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
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) {}
        try { if (session != null) { session.setActive(false); session.release(); session = null; } } catch (Exception ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
