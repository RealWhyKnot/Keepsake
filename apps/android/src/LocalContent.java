package dev.whyknot.keepsake;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.IOException;
import java.util.Map;

final class LocalContent extends WebViewClient {
    private final AssetManager assets;
    private final String origin;
    private final Runnable ready;

    LocalContent(AssetManager assets, String origin, Runnable ready) {
        this.assets = assets;
        this.origin = origin;
        this.ready = ready;
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return !request.isForMainFrame() || !request.getUrl().toString().equals(origin + "/app.html");
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        if (url.equals(origin + "/app.html") && url.equals(view.getUrl())) ready.run();
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Map.of(), null);
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        String path = uri.getEncodedPath();
        if (!request.getMethod().equals("GET") || path == null || !uri.toString().equals(origin + path)) return missing();
        String type = switch (path) {
            case "/app.html" -> "text/html";
            case "/app.js", "/keys.js", "/vault.js" -> "text/javascript";
            case "/controls.css", "/layout.css", "/navigation.css", "/entry.css" -> "text/css";
            case "/keepsake.wasm" -> "application/wasm";
            case "/icons/32.png", "/icons/128.png" -> "image/png";
            default -> null;
        };
        if (type == null) return missing();
        try {
            return new WebResourceResponse(type, type.startsWith("text/") ? "UTF-8" : null, 200, "OK",
                Map.of("Cache-Control", "no-store", "X-Content-Type-Options", "nosniff", "Cross-Origin-Resource-Policy", "same-origin"),
                assets.open(path.substring(1)));
        } catch (IOException error) {
            return missing();
        }
    }
}
