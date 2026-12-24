package dev.whyknot.keepsake;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.ValueCallback;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class Documents implements AutoCloseable {
    private static final int IMPORT = 1;
    private static final int EXPORT = 2;
    private static final long PICKER_TIMEOUT_MS = 300_000;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final VaultActivity activity;
    private final Runnable timeout = this::expire;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private ValueCallback<Uri[]> selection;
    private Bridge bridge;
    private String requestId;
    private String data;

    Documents(VaultActivity activity) {
        this.activity = activity;
    }

    boolean choosing() {
        return selection != null || bridge != null;
    }

    boolean choose(ValueCallback<Uri[]> callback) {
        if (choosing()) return false;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        try {
            activity.startActivityForResult(intent, IMPORT);
            selection = callback;
            main.postDelayed(timeout, PICKER_TIMEOUT_MS);
            return true;
        } catch (ActivityNotFoundException error) {
            return false;
        }
    }

    private static String safeName(String raw) {
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > 128 || trimmed.equals(".") || trimmed.equals("..")
                || trimmed.contains("..") || trimmed.contains("/") || trimmed.contains("\\")) {
            throw new IllegalArgumentException("Invalid file name");
        }
        for (int index = 0; index < trimmed.length(); index++) {
            if (Character.isISOControl(trimmed.charAt(index))) {
                throw new IllegalArgumentException("Invalid file name");
            }
        }
        return trimmed;
    }

    void save(Bridge sender, String id, String name, String base64) {
        if (choosing()) throw new IllegalStateException("A file picker is already open");
        String safe = safeName(name);
        String mime = switch (safe) {
            case "keepsake.kdbx" -> "application/octet-stream";
            case "keepsake-recovery-sheet.txt" -> "text/plain";
            default -> "application/octet-stream";
        };
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime).putExtra(Intent.EXTRA_TITLE, safe);
        activity.startActivityForResult(intent, EXPORT);
        bridge = sender;
        requestId = id;
        data = base64;
        main.postDelayed(timeout, PICKER_TIMEOUT_MS);
    }

    void result(int code, int status, Intent result) {
        Uri uri = status == Activity.RESULT_OK && result != null ? result.getData() : null;
        boolean valid = uri != null && "content".equals(uri.getScheme());
        if (code == IMPORT && selection != null) {
            main.removeCallbacks(timeout);
            ValueCallback<Uri[]> callback = selection;
            selection = null;
            callback.onReceiveValue(valid ? new Uri[] { uri } : null);
        } else if (code == EXPORT && bridge != null) {
            main.removeCallbacks(timeout);
            Bridge target = bridge;
            String id = requestId;
            String base64 = data;
            bridge = null;
            requestId = null;
            data = null;
            if (!valid) {
                target.reply(id, null, "Cancelled.");
                return;
            }
            writer.execute(() -> write(target, id, uri, base64));
        }
    }

    private void write(Bridge target, String id, Uri uri, String base64) {
        try (OutputStream output = activity.getContentResolver().openOutputStream(uri, "wt")) {
            if (output == null) throw new IOException("No output file");
            byte[] bytes = Base64.decode(base64, Base64.NO_WRAP);
            try {
                output.write(bytes);
            } finally {
                Arrays.fill(bytes, (byte) 0);
            }
        } catch (IOException | SecurityException | IllegalArgumentException error) {
            activity.runOnUiThread(() -> target.reply(id, null, "Couldn’t save the file."));
            return;
        }
        activity.runOnUiThread(() -> target.reply(id, null, null));
    }

    void cancelSave(String id) {
        if (id.equals(requestId)) expire();
    }

    private void expire() {
        if (!choosing()) return;
        dismiss();
        activity.pickerExpired();
    }

    void dismiss() {
        main.removeCallbacks(timeout);
        if (selection != null) selection.onReceiveValue(null);
        selection = null;
        if (bridge != null) bridge.reply(requestId, null, "Cancelled.");
        bridge = null;
        requestId = null;
        data = null;
    }

    @Override
    public void close() {
        dismiss();
        writer.shutdownNow();
    }
}
