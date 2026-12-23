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
    protected void onDestroy() {
        /* activity destruída = WebView destruída = sem música: limpa o serviço
           para não ficar notificação/foreground service órfão */
        try {
            stopService(new Intent(this, MediaPlaybackService.class));
        } catch (Exception ignored) {}
        super.onDestroy();
    }
}
