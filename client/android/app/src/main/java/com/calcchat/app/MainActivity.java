package com.calcchat.app;

import android.os.Bundle;
import android.view.WindowManager;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // FLAG_SECURE blocks screenshots, screen recording and the recent-apps preview.
        // It is ON by default in every build (debug too); the user can switch it off in Settings
        // ("Block screenshots"), and that choice is kept in the "ui" preferences.
        boolean secure = getSharedPreferences("ui", MODE_PRIVATE).getBoolean("secure", true);
        if (secure) {
            getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        }
        registerPlugin(WatcherPlugin.class);
        super.onCreate(savedInstanceState);
        // The back button goes one screen back inside the app (the page decides); it never closes the app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript(
                    "!!(window.ccBack && window.ccBack())",
                    handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
            }
        });
    }
}
