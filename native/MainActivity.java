package com.saaf.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SaafOcrPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
