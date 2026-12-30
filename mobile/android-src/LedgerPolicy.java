package com.personalledger.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

// 纯 Java 边界。系统服务与文件选择器的返回值也必须经过校验。
final class LedgerPolicy {
    static final String ORIGIN = "https://ledger.localhost";
    static final String LEDGER = ORIGIN + "/ledger.html";
    static final int LIMIT = 5 * 1024 * 1024;

    static boolean connection(String href) {
        return (ORIGIN + "/").equals(href) || (ORIGIN + "/index.html").equals(href)
            || (ORIGIN + "/?reset=1").equals(href) || (ORIGIN + "/index.html?reset=1").equals(href);
    }

    static boolean allowed(String href, boolean bundled, String action) {
        boolean setup = connection(href);
        if (!setup && !(bundled && LEDGER.equals(href))) return false;
        if ("init".equals(action) || "backResult".equals(action)) return true;
        if (setup) return "openService".equals(action);
        return "showReminder".equals(action) || "openBackup".equals(action) || "saveBackup".equals(action);
    }

    static boolean service(String value) {
        if (value == null || value.length() > 2048 || value.indexOf('@') >= 0) return false;
        try {
            URI uri = URI.create(value);
            String host = uri.getHost();
            return ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))
                && host != null && !"ledger.localhost".equalsIgnoreCase(host.replaceFirst("[.]+$", ""))
                && uri.getRawUserInfo() == null && uri.getRawQuery() == null && uri.getRawFragment() == null
                && uri.getPort() <= 65535;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    static boolean jsonName(String name) {
        return name != null && name.length() > 5 && name.toLowerCase(Locale.ROOT).endsWith(".json")
            && name.indexOf('/') < 0 && name.indexOf('\\') < 0;
    }

    static final class Rejected extends IOException {
        final String code;
        Rejected(String code) { this.code = code; }
    }

    static byte[] bytes(String text) throws Rejected {
        if (text.length() > LIMIT) throw new Rejected("TOO_LARGE");
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > LIMIT) throw new Rejected("TOO_LARGE");
        return bytes;
    }

    static String read(InputStream input) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer, 0, Math.min(buffer.length, LIMIT + 1 - out.size()))) != -1) {
            if (count == 0) throw new Rejected("INVALID_FILE");
            if (out.size() + count > LIMIT) throw new Rejected("TOO_LARGE");
            out.write(buffer, 0, count);
        }
        try {
            String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(out.toByteArray())).toString();
            return text.startsWith("\ufeff") ? text.substring(1) : text;
        } catch (CharacterCodingException e) {
            throw new Rejected("INVALID_FILE");
        }
    }
}
