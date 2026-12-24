package dev.whyknot.keepsake;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.SystemClock;
import java.util.UUID;

final class SecretClipboard {
    private static final String SOURCE = "dev.whyknot.keepsake.source";
    private final ClipboardManager manager;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable expiration = this::clear;
    private String marker;
    private long expires;

    SecretClipboard(ClipboardManager manager) {
        this.manager = manager;
    }

    void copy(String value) {
        String next = UUID.randomUUID().toString();
        ClipData clip = ClipData.newPlainText("Keepsake", value);
        PersistableBundle extras = new PersistableBundle();
        String sensitive = Build.VERSION.SDK_INT >= 33 ? ClipDescription.EXTRA_IS_SENSITIVE : "android.content.extra.IS_SENSITIVE";
        extras.putBoolean(sensitive, true);
        extras.putString(SOURCE, next);
        clip.getDescription().setExtras(extras);
        manager.setPrimaryClip(clip);
        marker = next;
        expires = SystemClock.elapsedRealtime() + 30_000;
        handler.removeCallbacks(expiration);
        handler.postDelayed(expiration, 30_000);
    }

    void onFocus() {
        if (SystemClock.elapsedRealtime() >= expires) clear();
    }

    void clear() {
        handler.removeCallbacks(expiration);
        if (marker == null) return;
        ClipDescription current = manager.getPrimaryClipDescription();
        if (current == null) {
            expires = 0;
            return;
        }
        if (current.getExtras() != null && marker.equals(current.getExtras().getString(SOURCE))) {
            manager.clearPrimaryClip();
        }
        marker = null;
    }
}
