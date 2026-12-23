package ao.toc.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.ValueCallback;

import com.getcapacitor.Bridge;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * Ponte entre o player-bridge (JS) e o MediaPlaybackService.
 *
 * JS → nativo:  TocMedia.update({ title, artist, playing, position })
 *   playing=true  → arranca o serviço em primeiro plano (música continua ao minimizar)
 *   playing=false → para o serviço (pausa = sem serviço, sem notificação órfã)
 * nativo → JS:   botões da notificação / fones / lockscreen → window.__tocMedia.*
 */
@CapacitorPlugin(name = "TocMedia")
public class TocMediaPlugin extends Plugin {

    private static TocMediaPlugin instance;

    @Override
    public void load() {
        instance = this;
        /* Android 13+: sem POST_NOTIFICATIONS a notificação de media (com o
           botão Pausar) não aparece — pede uma vez, no arranque da app. */
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                Context ctx = getContext();
                if (ctx != null && ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                        != PackageManager.PERMISSION_GRANTED) {
                    Activity act = getActivity();
                    if (act != null) {
                        act.requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 7331);
                    }
                }
            }
        } catch (Exception ignored) {}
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
        if (title == null) title = "TOC";
        if (artist == null) artist = "";
        Boolean playingObj = call.getBoolean("playing");
        Boolean wantsObj = call.getBoolean("userWantsPlay");
        /* estado central único: userWantsPlay (fallback para playing) */
        boolean playing = wantsObj != null ? wantsObj : (playingObj != null && playingObj);
        Double posObj = call.getDouble("position");
        long position = posObj != null ? (long) (posObj.doubleValue()) : 0L;
        position = Math.max(0L, position);

        /* partilha o estado central com o serviço (watchdog nativo lê daqui) */
        MediaPlaybackService.userWantsPlay = playing;
        MediaPlaybackService.lastTitle = title;
        MediaPlaybackService.lastArtist = artist;
        MediaPlaybackService.lastPosition = position;

        Intent i = new Intent(ctx, MediaPlaybackService.class);
        i.setAction(MediaPlaybackService.ACTION_UPDATE);
        i.putExtra("title", title);
        i.putExtra("artist", artist);
        i.putExtra("position", position);
        i.putExtra("userWantsPlay", playing);

        try {
            if (playing) {
                if (!MediaPlaybackService.isRunning() && Build.VERSION.SDK_INT >= 26) {
                    ctx.startForegroundService(i);
                } else {
                    ctx.startService(i);
                }
            } else {
                /* pausa do utilizador = só aqui o serviço para */
                ctx.stopService(i);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("TocMedia: " + e.getMessage());
        }
    }

    /** Callback da sonda do watchdog nativo: player está em pausa? */
    interface StateCallback {
        void onState(boolean paused);
    }

    /**
     * Watchdog nativo (serviço Android, Handler a cada 3s): pergunta ao player
     * o estado real via window.__tocMedia.state(). Quem vigia é o nativo.
     */
    static void queryPaused(final StateCallback cb) {
        final TocMediaPlugin p = instance;
        if (p == null || cb == null) return;
        try {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Bridge b = p.getBridge();
                        if (b == null || b.getWebView() == null) return;
                        b.getWebView().evaluateJavascript(
                            "(window.__tocMedia&&window.__tocMedia.state)?window.__tocMedia.state():null",
                            new ValueCallback<String>() {
                                @Override
                                public void onReceiveValue(String value) {
                                    boolean paused = true;
                                    try {
                                        if (value != null && !"null".equals(value) && !"undefined".equals(value)) {
                                            String raw = value;
                                            if (raw.length() > 1 && raw.startsWith("\"") && raw.endsWith("\"")) {
                                                raw = new JSONObject("{\"v\":" + raw + "}").getString("v");
                                            }
                                            JSONObject o = new JSONObject(raw);
                                            paused = o.optBoolean("paused", true);
                                        }
                                    } catch (Exception ignored) {}
                                    try { cb.onState(paused); } catch (Exception ignored) {}
                                }
                            });
                    } catch (Exception ignored) {}
                }
            });
        } catch (Exception ignored) {}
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
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }
}
