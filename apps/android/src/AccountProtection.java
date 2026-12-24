package dev.whyknot.keepsake;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class AccountProtection {
    private static final String PROVIDER = "AndroidKeyStore";
    private static final String ALIAS = "Keepsake.Account";
    private static final int NONCE_BYTES = 12;

    private static KeyStore store() throws GeneralSecurityException, IOException {
        KeyStore keys = KeyStore.getInstance(PROVIDER);
        keys.load(null);
        return keys;
    }

    private static SecretKey key(boolean create) throws GeneralSecurityException, IOException {
        KeyStore keys = store();
        if (keys.containsAlias(ALIAS)) return (SecretKey) keys.getKey(ALIAS, null);
        if (!create) throw new GeneralSecurityException("Missing device key");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
        return generator.generateKey();
    }

    static synchronized String protect(String text) throws GeneralSecurityException, IOException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] plain = text.getBytes(StandardCharsets.UTF_8);
        try {
            byte[] nonce = cipher.getIV();
            if (nonce.length != NONCE_BYTES) throw new GeneralSecurityException("Unexpected nonce size");
            byte[] encrypted = cipher.doFinal(plain);
            byte[] data = ByteBuffer.allocate(nonce.length + encrypted.length).put(nonce).put(encrypted).array();
            return Base64.encodeToString(data, Base64.NO_WRAP);
        } finally {
            Arrays.fill(plain, (byte) 0);
        }
    }

    static synchronized String unprotect(String value) throws GeneralSecurityException, IOException {
        byte[] bytes = Base64.decode(value, Base64.NO_WRAP);
        if (bytes.length < NONCE_BYTES + 16) throw new GeneralSecurityException("Invalid protected account");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, bytes, 0, NONCE_BYTES));
        byte[] plain = cipher.doFinal(bytes, NONCE_BYTES, bytes.length - NONCE_BYTES);
        try {
            return new String(plain, StandardCharsets.UTF_8);
        } finally {
            Arrays.fill(plain, (byte) 0);
        }
    }

    static synchronized void forget() throws GeneralSecurityException, IOException {
        store().deleteEntry(ALIAS);
    }
}
