package ao.toc.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.util.Base64;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.Bridge;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileOutputStream;
import java.util.HashMap;
import java.util.Map;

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

    /** Entrega uma fonte reproduzível ao player nativo, que continua vivo sem a WebView. */
    @PluginMethod
    public void play(PluginCall call) {
        Context ctx = getContext();
        String uri = call.getString("uri", "");
        if (ctx == null || uri == null || uri.length() == 0) { call.reject("TocMedia: fonte vazia"); return; }
        String title = call.getString("title", "TOC");
        String artist = call.getString("artist", "");
        long position = Math.max(0L, call.getLong("position", 0L));
        /* O erro pertence à faixa anterior. Limpa antes do serviço emitir
           qualquer estado enquanto prepara esta nova tentativa. */
        MediaPlaybackService.playerFailed = false;
        MediaPlaybackService.userWantsPlay = true;
        MediaPlaybackService.lastTitle = title;
        MediaPlaybackService.lastArtist = artist;
        MediaPlaybackService.lastPosition = position;
        Intent i = new Intent(ctx, MediaPlaybackService.class);
        i.setAction(MediaPlaybackService.ACTION_UPDATE);
        i.putExtra("title", title);
        i.putExtra("artist", artist);
        i.putExtra("position", position);
        i.putExtra("userWantsPlay", true);
        i.putExtra("mediaUrl", uri);
        try {
            if (!MediaPlaybackService.isRunning() && Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
            call.resolve();
        } catch (Exception e) { call.reject("TocMedia: " + e.getMessage()); }
    }

    @PluginMethod
    public void pause(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) { call.reject("TocMedia: sem contexto"); return; }
        try { ctx.startService(new Intent(ctx, MediaPlaybackService.class).setAction(MediaPlaybackService.ACTION_PAUSE)); call.resolve(); }
        catch (Exception e) { call.reject("TocMedia: " + e.getMessage()); }
    }

    @PluginMethod
    public void seek(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) { call.reject("TocMedia: sem contexto"); return; }
        Intent i = new Intent(ctx, MediaPlaybackService.class).setAction("ao.toc.app.action.SEEK");
        i.putExtra("position", Math.max(0L, call.getLong("position", 0L)));
        try { ctx.startService(i); call.resolve(); } catch (Exception e) { call.reject("TocMedia: " + e.getMessage()); }
    }

    @PluginMethod
    public void getState(PluginCall call) {
        JSObject state = new JSObject();
        state.put("position", MediaPlaybackService.playerPosition);
        state.put("duration", MediaPlaybackService.playerDuration);
        state.put("playing", MediaPlaybackService.playerIsPlaying);
        state.put("ready", MediaPlaybackService.playerIsReady);
        state.put("userWantsPlay", MediaPlaybackService.userWantsPlay);
        state.put("failed", MediaPlaybackService.playerFailed);
        call.resolve(state);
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
        super.handleOnDestroy();
    }
}
