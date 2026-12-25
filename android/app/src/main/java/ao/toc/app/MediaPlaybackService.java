package ao.toc.app;

import android.app.PendingIntent;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import androidx.annotation.Nullable;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

/** Android playback engine hosted outside the Capacitor WebView. */
public class MediaPlaybackService extends MediaSessionService {
    static final String ACTION_PLAY = "ao.toc.app.action.PLAY";
    static final String ACTION_PAUSE = "ao.toc.app.action.PAUSE";
    static final String ACTION_NEXT = "ao.toc.app.action.NEXT";
    static final String ACTION_PREV = "ao.toc.app.action.PREV";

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

    private ExoPlayer player;
    private MediaSession mediaSession;
    private String lastEndedItemId = "";

    static boolean isRunning() { return running; }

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

        player = new ExoPlayer.Builder(this)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build();
        player.setHandleAudioBecomingNoisy(true);
        player.setAudioAttributes(
            new androidx.media3.common.AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .build(),
            true
        );
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                playerIsReady = state == Player.STATE_READY || state == Player.STATE_ENDED;
                if (state == Player.STATE_ENDED) {
                    String id = player.getCurrentMediaItem() != null
                        ? player.getCurrentMediaItem().mediaId : "";
                    if (!id.equals(lastEndedItemId)) {
                        lastEndedItemId = id;
                        TocMediaPlugin.dispatchAction("ao.toc.app.action.NEXT");
                    }
                } else if (state == Player.STATE_READY) {
                    lastEndedItemId = "";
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
            public void onPlayerError(PlaybackException error) {
                player.pause();
                playerFailed = true;
                userWantsPlay = false;
                playerIsPlaying = false;
                publishState();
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
        if (player != null) {
            playerPosition = Math.max(0L, player.getCurrentPosition());
            long duration = player.getDuration();
            playerDuration = duration == C.TIME_UNSET ? 0L : Math.max(0L, duration);
            playerIsPlaying = player.isPlaying();
            playerIsReady = player.getPlaybackState() == Player.STATE_READY
                || player.getPlaybackState() == Player.STATE_ENDED;
            userWantsPlay = player.getPlayWhenReady();
            lastPosition = playerPosition;
            MediaItem item = player.getCurrentMediaItem();
            if (item != null) {
                playerMediaId = item.mediaId;
                if (item.localConfiguration != null && item.localConfiguration.uri != null) {
                    playerMediaUri = item.localConfiguration.uri.toString();
                }
            }
            MediaMetadata metadata = player.getMediaMetadata();
            if (metadata.title != null) lastTitle = metadata.title.toString();
            if (metadata.artist != null) lastArtist = metadata.artist.toString();
            if (metadata.artworkUri != null) playerArtworkUri = metadata.artworkUri.toString();
        }
        TocMediaPlugin.emitPlaybackState(
            playerPosition, playerDuration, playerIsPlaying, playerIsReady,
            userWantsPlay, playerFailed
        );
    }

    @Override
    public void onDestroy() {
        running = false;
        userWantsPlay = false;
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
