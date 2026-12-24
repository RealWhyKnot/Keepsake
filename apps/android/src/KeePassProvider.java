package dev.whyknot.keepsake;

import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.provider.DocumentsContract.Root;
import android.provider.DocumentsProvider;
import android.util.Base64;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Arrays;

public final class KeePassProvider extends DocumentsProvider {
    private static final String ROOT_ID = "keepsake-root";
    private static final String DIR_DOC_ID = "keepsake-dir";
    private static final String FILE_DOC_ID = "vault.kdbx";
    private static final String MIME_KDBX = "application/octet-stream";

    private static final String[] DEFAULT_ROOT_PROJECTION = new String[] {
        Root.COLUMN_ROOT_ID,
        Root.COLUMN_FLAGS,
        Root.COLUMN_ICON,
        Root.COLUMN_TITLE,
        Root.COLUMN_DOCUMENT_ID,
        Root.COLUMN_MIME_TYPES,
    };

    private static final String[] DEFAULT_DOCUMENT_PROJECTION = new String[] {
        Document.COLUMN_DOCUMENT_ID,
        Document.COLUMN_MIME_TYPE,
        Document.COLUMN_DISPLAY_NAME,
        Document.COLUMN_LAST_MODIFIED,
        Document.COLUMN_FLAGS,
        Document.COLUMN_SIZE,
    };

    static File vaultFile(Context context) {
        File folder = new File(context.getFilesDir(), "keepass");
        return new File(folder, FILE_DOC_ID);
    }

    static String authority(Context context) {
        return context.getPackageName() + ".documents";
    }

    static void notifyChanged(Context context) {
        Uri children = DocumentsContract.buildChildDocumentsUri(authority(context), DIR_DOC_ID);
        context.getContentResolver().notifyChange(children, null);
    }

    static void writeCache(Context context, String base64) throws IOException {
        byte[] bytes = Base64.decode(base64, Base64.NO_WRAP);
        try {
            if (bytes.length < 32 || bytes[0] != 0x03 || (bytes[1] & 0xff) != 0xd9
                    || (bytes[2] & 0xff) != 0xa2 || (bytes[3] & 0xff) != 0x9a) {
                throw new IllegalArgumentException("Not a KeePass file");
            }
            File target = vaultFile(context);
            File folder = target.getParentFile();
            if (folder != null && !folder.exists() && !folder.mkdirs()) {
                throw new IOException("Couldn't create KeePass folder");
            }
            File temp = new File(folder, "vault.kdbx.tmp");
            try (FileOutputStream out = new FileOutputStream(temp)) {
                out.write(bytes);
                out.getFD().sync();
            }
            if (!temp.renameTo(target)) {
                if (temp.exists() && !temp.delete()) {
                    throw new IOException("Couldn't replace KeePass file");
                }
                throw new IOException("Couldn't replace KeePass file");
            }
            notifyChanged(context);
        } finally {
            Arrays.fill(bytes, (byte) 0);
        }
    }

    static String readCache(Context context) throws IOException {
        File target = vaultFile(context);
        if (!target.isFile()) return null;
        byte[] bytes = Files.readAllBytes(target.toPath());
        try {
            return Base64.encodeToString(bytes, Base64.NO_WRAP);
        } finally {
            Arrays.fill(bytes, (byte) 0);
        }
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Cursor queryRoots(String[] projection) {
        MatrixCursor result = new MatrixCursor(projection != null ? projection : DEFAULT_ROOT_PROJECTION);
        Context context = getContext();
        if (context == null || !vaultFile(context).isFile()) return result;
        MatrixCursor.RowBuilder row = result.newRow();
        row.add(Root.COLUMN_ROOT_ID, ROOT_ID);
        row.add(Root.COLUMN_FLAGS, Root.FLAG_LOCAL_ONLY);
        row.add(Root.COLUMN_ICON, context.getApplicationInfo().icon);
        row.add(Root.COLUMN_TITLE, "Keepsake");
        row.add(Root.COLUMN_DOCUMENT_ID, DIR_DOC_ID);
        row.add(Root.COLUMN_MIME_TYPES, MIME_KDBX);
        return result;
    }

    @Override
    public Cursor queryDocument(String documentId, String[] projection) throws FileNotFoundException {
        MatrixCursor result = new MatrixCursor(projection != null ? projection : DEFAULT_DOCUMENT_PROJECTION);
        Context context = getContext();
        if (context == null) throw new FileNotFoundException("Provider unavailable");
        if (DIR_DOC_ID.equals(documentId)) {
            addDirRow(result);
            return result;
        }
        if (FILE_DOC_ID.equals(documentId)) {
            File file = vaultFile(context);
            if (!file.isFile()) throw new FileNotFoundException("No KeePass file published yet");
            addFileRow(result, file);
            return result;
        }
        throw new FileNotFoundException("Unknown document");
    }

    @Override
    public Cursor queryChildDocuments(String parentDocumentId, String[] projection, String sortOrder)
            throws FileNotFoundException {
        if (!DIR_DOC_ID.equals(parentDocumentId)) throw new FileNotFoundException("Unknown folder");
        MatrixCursor result = new MatrixCursor(projection != null ? projection : DEFAULT_DOCUMENT_PROJECTION);
        Context context = getContext();
        if (context == null) return result;
        File file = vaultFile(context);
        if (file.isFile()) addFileRow(result, file);
        return result;
    }

    @Override
    public ParcelFileDescriptor openDocument(String documentId, String mode, CancellationSignal signal)
            throws FileNotFoundException {
        Context context = getContext();
        if (context == null || !FILE_DOC_ID.equals(documentId)) {
            throw new FileNotFoundException("Unknown document");
        }
        File file = vaultFile(context);
        if (!file.isFile()) throw new FileNotFoundException("No KeePass file published yet");
        int accessMode = ParcelFileDescriptor.parseMode(mode);
        boolean isWrite = mode.indexOf('w') >= 0;
        if (!isWrite) {
            return ParcelFileDescriptor.open(file, accessMode);
        }
        try {
            return ParcelFileDescriptor.open(
                file,
                accessMode,
                new Handler(Looper.getMainLooper()),
                error -> notifyChanged(context)
            );
        } catch (IOException error) {
            throw new FileNotFoundException("Couldn't open KeePass file for writing");
        }
    }

    private static void addDirRow(MatrixCursor cursor) {
        MatrixCursor.RowBuilder row = cursor.newRow();
        row.add(Document.COLUMN_DOCUMENT_ID, DIR_DOC_ID);
        row.add(Document.COLUMN_MIME_TYPE, Document.MIME_TYPE_DIR);
        row.add(Document.COLUMN_DISPLAY_NAME, "Keepsake");
        row.add(Document.COLUMN_LAST_MODIFIED, 0L);
        row.add(Document.COLUMN_FLAGS, 0);
        row.add(Document.COLUMN_SIZE, 0L);
    }

    private static void addFileRow(MatrixCursor cursor, File file) {
        MatrixCursor.RowBuilder row = cursor.newRow();
        row.add(Document.COLUMN_DOCUMENT_ID, FILE_DOC_ID);
        row.add(Document.COLUMN_MIME_TYPE, MIME_KDBX);
        row.add(Document.COLUMN_DISPLAY_NAME, FILE_DOC_ID);
        row.add(Document.COLUMN_LAST_MODIFIED, file.lastModified());
        row.add(Document.COLUMN_FLAGS, Document.FLAG_SUPPORTS_WRITE);
        row.add(Document.COLUMN_SIZE, file.length());
    }
}
