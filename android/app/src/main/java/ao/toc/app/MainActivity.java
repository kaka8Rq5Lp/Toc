package ao.toc.app;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        /* antes do super: entra no bridgeBuilder e fica registado no bridge */
        registerPlugin(TocMediaPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    public void onStart() {
        super.onStart();
        /* app visível: o watchdog nativo só retoma quando a app está escondida */
        MediaPlaybackService.setAppHidden(this, false);
    }

    @Override
    public void onResume() {
        super.onResume();
        MediaPlaybackService.setAppHidden(this, false);
    }

    @Override
    public void onPause() {
        /* 1º plano virtual permanente: onPause NÃO pausa a música nem muda o estado
           (userWantsPlay). Nunca chamar webView.onPause() nem pauseTimers(): a
           WebView fica sempre ativa. Só garante foreground service mediaPlayback
           ligado, wake lock agarrado e MediaSession em playing se userWantsPlay=true. */
        MediaPlaybackService.ensureForeground(this);
        super.onPause();
    }

    @Override
    public void onStop() {
        /* minimizar/esconder: NÃO pausa música nem muda o estado; só marca a app
           como escondida (watchdog) e garante o foreground service + locks + session. */
        MediaPlaybackService.setAppHidden(this, true);
        super.onStop();
    }

    @Override
    public void onDestroy() {
        /* activity destruída = WebView destruída = sem música: limpa o serviço
           para não ficar notificação/foreground service órfão */
        try {
            stopService(new Intent(this, MediaPlaybackService.class));
        } catch (Exception ignored) {}
        super.onDestroy();
    }
}
