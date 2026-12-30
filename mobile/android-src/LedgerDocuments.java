package com.personalledger.app;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import org.json.JSONException;
import org.json.JSONObject;
import static com.personalledger.app.LedgerPolicy.Rejected;

final class LedgerDocuments {
    interface Access { boolean current(); }

    static Intent picker(boolean save) {
        Intent intent = new Intent(save ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType("application/json")
            .putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        if (save) intent.putExtra(Intent.EXTRA_TITLE, "ledger-backup.json");
        return intent;
    }

    static void validate(String text) throws Rejected {
        try {
            JSONObject backup = new JSONObject(text);
            if (backup.optJSONArray("fundAccounts") != null && backup.optJSONArray("creditAccounts") != null) return;
        } catch (JSONException | StackOverflowError ignored) {
            // Android 的 JSON 解析器允许部分宽松语法，页面交付前还会用 JSON.parse 严格复核。
        }
        throw new Rejected("INVALID_FILE");
    }

    // 只在后台线程处理本次系统选择返回的单个文档。不持久化 URI 权限，不接受网页路径。
    static String transfer(ContentResolver resolver, Uri uri, byte[] save, Access access) throws IOException {
        if (uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority() == null) {
            throw new Rejected("INVALID_FILE");
        }
        String[] fields = { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE, DocumentsContract.Document.COLUMN_FLAGS };
        try (Cursor cursor = resolver.query(uri, fields, null, null, null)) {
            if (cursor == null || cursor.getCount() != 1 || !cursor.moveToFirst()
                || !LedgerPolicy.jsonName(cursor.getString(0))
                || (cursor.getInt(2) & DocumentsContract.Document.FLAG_VIRTUAL_DOCUMENT) != 0) {
                throw new Rejected("INVALID_FILE");
            }
            if (!cursor.isNull(1)) {
                long size = cursor.getLong(1);
                if (save != null && size > 0) throw new Rejected("FILE_EXISTS");
                if (size > LedgerPolicy.LIMIT) throw new Rejected("TOO_LARGE");
            }
        }
        if (!access.current()) throw new Rejected("PERMISSION_DENIED");
        if (save == null) {
            try (InputStream input = resolver.openInputStream(uri)) {
                if (input == null) throw new Rejected("INVALID_FILE");
                String text = LedgerPolicy.read(input);
                validate(text);
                return text;
            }
        }
        // rw 不要求截断。拒绝已有内容、管道及无法确认大小的目标。
        ParcelFileDescriptor fd = resolver.openFileDescriptor(uri, "rw");
        if (fd == null) throw new Rejected("INVALID_FILE");
        try (OutputStream output = new ParcelFileDescriptor.AutoCloseOutputStream(fd)) {
            long size = fd.getStatSize();
            if (size != 0) throw new Rejected(size > 0 ? "FILE_EXISTS" : "INVALID_FILE");
            if (!access.current()) throw new Rejected("PERMISSION_DENIED");
            output.write(save);
        }
        return null;
    }
}
