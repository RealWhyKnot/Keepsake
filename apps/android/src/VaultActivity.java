package dev.whyknot.keepsake;

import android.app.Activity;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

public final class VaultActivity extends Activity {
    private FrameLayout root;
    private WebView browser;
    private SecretClipboard clipboard;
    private Documents documents;
    private Bridge bridge;
    private boolean isLocal;
    private boolean stopped;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        isLocal = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (!isLocal) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        clipboard = new SecretClipboard(getSystemService(ClipboardManager.class));
        documents = new Documents(this);
        root = new FrameLayout(this);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets padding = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(root);
    }

    @Override
    protected void onStart() {
        super.onStart();
        stopped = false;
        if (browser != null) return;
        String origin = isLocal ? "https://localhost" : "https://appassets.androidplatform.net";
        WebView view = new WebView(this);
        browser = view;
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        CookieManager.getInstance().setAcceptCookie(false);
        view.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        view.setImportantForContentCapture(View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS);
        view.setSaveEnabled(false);
        view.setWebViewClient(new LocalContent(getAssets(), origin, () -> {
            if (view != browser) return;
            if (bridge != null) bridge.close();
            bridge = new Bridge(this, view, origin, clipboard, isLocal);
        }));
        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView source, ValueCallback<Uri[]> callback, FileChooserParams parameters) {
                return source == browser && documents.choose(callback);
            }
        });
        root.addView(view);
        view.loadUrl(origin + "/app.html");
    }

    Documents documents() {
        return documents;
    }

    void pickerExpired() {
        if (stopped) lock();
    }

    @Override
    protected void onActivityResult(int code, int status, Intent result) {
        super.onActivityResult(code, status, result);
        documents.result(code, status, result);
    }

    private void back() {
        if (bridge == null) moveTaskToBack(true);
        else bridge.back();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (Build.VERSION.SDK_INT < 33 && event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) back();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused && clipboard != null) clipboard.onFocus();
    }

    private void lock() {
        if (bridge != null) {
            bridge.close();
            bridge = null;
        }
        if (browser != null) {
            root.removeView(browser);
            browser.destroy();
            browser = null;
        }
    }

    @Override
    protected void onStop() {
        stopped = true;
        if (!documents.choosing()) lock();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        documents.close();
        lock();
        clipboard.clear();
        super.onDestroy();
    }
}
