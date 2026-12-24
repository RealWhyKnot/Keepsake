package dev.whyknot.keepsake;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

final class Bridge implements AutoCloseable {
    private final VaultActivity owner;
    private final SecretClipboard clipboard;
    private final boolean isLocal;
    private final WebMessagePort port;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService workers = Executors.newFixedThreadPool(3);
    private final Map<String, ServerRequest> pending = new HashMap<>();
    private boolean closed;

    Bridge(VaultActivity owner, WebView view, String origin, SecretClipboard clipboard, boolean isLocal) {
        this.owner = owner;
        this.clipboard = clipboard;
        this.isLocal = isLocal;
        WebMessagePort[] channel = view.createWebMessageChannel();
        port = channel[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort source, WebMessage message) {
                if (!closed && source == port) receive(message.getData());
            }
        });
        view.postWebMessage(new WebMessage("keepsake", new WebMessagePort[] { channel[1] }), Uri.parse(origin));
    }

    static String text(JSONObject call, String name, int limit) throws JSONException {
        Object value = call.get(name);
        if (!(value instanceof String text) || text.length() > limit) throw new JSONException("Invalid field");
        return text;
    }

    void back() {
        if (!closed) port.postMessage(new WebMessage(JSONObject.quote("back")));
    }

    void reply(String id, Object value, String problem) {
        if (closed) return;
        try {
            JSONObject result = new JSONObject().put("id", id);
            if (problem == null) result.put("value", value);
            else result.put("problem", problem);
            port.postMessage(new WebMessage(result.toString()));
        } catch (JSONException | IllegalStateException error) {
            close();
        }
    }

    private void receive(String message) {
        if (message == null || message.length() > 129 * 1024 * 1024) return;
        String id = "";
        try {
            JSONObject call = new JSONObject(message);
            id = text(call, "id", 36);
            String action = text(call, "action", 32);
            if (!action.equals("save") && !action.equals("writeKeePassCache") && message.length() > 12 * 1024 * 1024) {
                throw new IllegalArgumentException("Device request too large");
            }
            switch (action) {
                case "request", "protect", "unprotect", "forget", "writeKeePassCache", "readKeePassCache" -> {
                    run(id, action, call);
                    return;
                }
                case "cancel" -> {
                    cancel(id);
                    owner.documents().cancelSave(id);
                    return;
                }
                case "copy" -> clipboard.copy(text(call, "text", 1024 * 1024));
                case "clearClipboard" -> {
                    clipboard.clear();
                    owner.documents().dismiss();
                }
                case "minimize" -> owner.moveTaskToBack(true);
                case "open" -> {
                    String url = ServerRequest.address(text(call, "url", 8192)).toASCIIString();
                    owner.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
                }
                case "save" -> {
                    owner.documents().save(this, id, text(call, "name", 128), text(call, "data", 128 * 1024 * 1024));
                    return;
                }
                default -> throw new IllegalArgumentException("Unknown device action");
            }
            reply(id, null, null);
        } catch (JSONException | SecurityException | IllegalArgumentException | IllegalStateException | ActivityNotFoundException error) {
            reply(id, null, "Android couldn’t finish that request.");
        }
    }

    private void run(String id, String action, JSONObject call) {
        if (pending.size() >= 32 || pending.containsKey(id)) {
            reply(id, null, "Too many requests. Try again.");
            return;
        }
        ServerRequest request = new ServerRequest();
        pending.put(id, request);
        Runnable timeout = () -> {
            if (pending.get(id) == request) {
                cancel(id);
                reply(id, null, "The request timed out.");
            }
        };
        main.postDelayed(timeout, request, 30_000);
        workers.execute(() -> {
            try {
                Object result = switch (action) {
                    case "request" -> request.send(call, isLocal);
                    case "protect" -> AccountProtection.protect(text(call, "text", 64 * 1024));
                    case "unprotect" -> AccountProtection.unprotect(text(call, "text", 128 * 1024));
                    case "forget" -> {
                        AccountProtection.forget();
                        yield null;
                    }
                    case "writeKeePassCache" -> {
                        KeePassProvider.writeCache(owner, text(call, "data", 70 * 1024 * 1024));
                        yield null;
                    }
                    case "readKeePassCache" -> KeePassProvider.readCache(owner);
                    default -> throw new IllegalArgumentException("Unknown operation");
                };
                complete(id, request, timeout, result, null);
            } catch (IOException | JSONException | IllegalArgumentException | GeneralSecurityException | SecurityException error) {
                String problem = action.equals("request") ? "Can’t reach the server." : "Android couldn’t open the saved account.";
                complete(id, request, timeout, null, problem);
            }
        });
    }

    private void complete(String id, ServerRequest request, Runnable timeout, Object result, String problem) {
        main.post(() -> {
            main.removeCallbacks(timeout);
            if (pending.remove(id, request)) reply(id, result, problem);
        });
    }

    private void cancel(String id) {
        ServerRequest request = pending.remove(id);
        if (request != null) {
            main.removeCallbacksAndMessages(request);
            request.cancel();
        }
    }

    @Override
    public void close() {
        if (closed) return;
        closed = true;
        main.removeCallbacksAndMessages(null);
        port.close();
        for (ServerRequest request : pending.values()) request.cancel();
        pending.clear();
        workers.shutdownNow();
    }
}
