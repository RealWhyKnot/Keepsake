package dev.whyknot.keepsake;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

final class ServerRequest {
    private static final int MAX_BYTES = 8 * 1024 * 1024;

    private volatile HttpURLConnection active;
    private volatile boolean cancelled;

    void cancel() {
        cancelled = true;
        HttpURLConnection connection = active;
        if (connection != null) connection.disconnect();
    }

    static URI address(String address) {
        URI uri = URI.create(address);
        if (uri.getHost() == null || uri.getRawUserInfo() != null ||
                !("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))) {
            throw new IllegalArgumentException("Invalid web address");
        }
        return uri;
    }

    private static boolean isPublicAuthRoute(String method, String path) {
        return method.equals("POST") && path.matches("/api/v1/(login|register)/(start|finish)");
    }

    private static boolean allowed(String method, String path) {
        return switch (method) {
            case "POST" -> path.matches("/api/v1/(login|register)/(start|finish)")
                || path.matches("/api/v1/account/password/(start|finish)")
                || path.equals("/api/v1/account/webdav")
                || path.equals("/api/v1/vault/rotate")
                || path.equals("/api/v1/shared-vaults")
                || path.matches("/api/v1/shared-vaults/[0-9a-f]{32}/(members|rotate)");
            case "GET" -> path.equals("/api/v1/devices") || path.equals("/api/v1/vault")
                || path.equals("/api/v1/account/keys") || path.equals("/api/v1/account/webdav")
                || path.equals("/api/v1/vault/kdbx") || path.equals("/api/v1/shared-vaults")
                || path.matches("/api/v1/users/[a-z0-9._@-]{1,64}/keys")
                || path.matches("/api/v1/vault/items[?]cursor=[0-9]{1,20}")
                || path.matches("/api/v1/shared-vaults/[0-9a-f]{32}/items[?]cursor=[0-9]{1,20}")
                || path.matches("/api/v1/vault/attachments/[0-9a-f]{32}/chunks([?]start=[0-9]{1,10}&count=[0-9]{1,3})?");
            case "PUT" -> path.equals("/api/v1/vault/items") || path.equals("/api/v1/vault")
                || path.equals("/api/v1/account/keys") || path.equals("/api/v1/vault/kdbx")
                || path.matches("/api/v1/shared-vaults/[0-9a-f]{32}/items")
                || path.matches("/api/v1/vault/attachments/[0-9a-f]{32}/chunks");
            case "DELETE" -> path.matches("/api/v1/devices/[0-9a-f]{32}")
                || path.equals("/api/v1/account/webdav")
                || path.matches("/api/v1/vault/attachments/[0-9a-f]{32}")
                || path.matches("/api/v1/shared-vaults/[0-9a-f]{32}");
            default -> false;
        };
    }

    private static String read(InputStream stream) throws IOException {
        if (stream == null) return "";
        try (stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16 * 1024];
            for (int count; (count = stream.read(buffer)) != -1;) {
                if (output.size() + count > MAX_BYTES) throw new IOException("Response too large");
                output.write(buffer, 0, count);
            }
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    JSONObject send(JSONObject call, boolean isLocal) throws IOException, JSONException {
        URI origin = address(Bridge.text(call, "server", 2048));
        if (!origin.getRawPath().isEmpty() || origin.getRawQuery() != null || origin.getRawFragment() != null ||
                !("https".equals(origin.getScheme()) || (isLocal && "127.0.0.1".equals(origin.getHost())))) {
            throw new IllegalArgumentException("Invalid server");
        }
        String method = Bridge.text(call, "method", 6);
        String path = Bridge.text(call, "path", 128);
        if (!allowed(method, path)) throw new IllegalArgumentException("Invalid route");
        HttpURLConnection connection = (HttpURLConnection) origin.resolve(path).toURL().openConnection();
        active = connection;
        try {
            if (cancelled) throw new IOException("Cancelled");
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestMethod(method);
            connection.setConnectTimeout(10_000);
            connection.setReadTimeout(30_000);
            if (!isPublicAuthRoute(method, path)) {
                String authorization = Bridge.text(call, "authorization", 256);
                if (!authorization.matches("Keepsake [A-Za-z0-9._=-]+")) throw new IllegalArgumentException("Invalid signature");
                connection.setRequestProperty("Authorization", authorization);
            }
            if (method.equals("POST") || method.equals("PUT")) {
                byte[] data = Bridge.text(call, "body", MAX_BYTES).getBytes(StandardCharsets.UTF_8);
                if (data.length > MAX_BYTES) throw new IOException("Request too large");
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(data.length);
                try (OutputStream body = connection.getOutputStream()) {
                    body.write(data);
                }
            }
            int status = connection.getResponseCode();
            if (status < 100 || (status >= 300 && status < 400)) throw new IOException("Unexpected response");
            String text = read(status >= 400 ? connection.getErrorStream() : connection.getInputStream());
            return new JSONObject().put("status", status).put("text", text);
        } finally {
            active = null;
            connection.disconnect();
        }
    }
}
