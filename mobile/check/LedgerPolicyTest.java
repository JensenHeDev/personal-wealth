package com.personalledger.app;

import com.sun.source.util.JavacTask;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaFileObject;
import javax.tools.ToolProvider;
import static com.personalledger.app.LedgerPolicy.*;

public class LedgerPolicyTest {
    private static void check(boolean pass) {
        if (!pass) throw new AssertionError();
    }

    private static void rejected(byte[] input, String code) throws Exception {
        try {
            read(new ByteArrayInputStream(input));
            throw new AssertionError();
        } catch (Rejected e) { check(code.equals(e.code)); }
    }

    public static void main(String[] sources) throws Exception {
        // 只解析语法，不伪造 Android 类型，也不将此检查当作 Android 编译。
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        try (var files = compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            var task = (JavacTask) compiler.getTask(null, files, diagnostics, List.of("-proc:none"),
                null, files.getJavaFileObjects(sources));
            int count = 0;
            for (var unit : task.parse()) {
                check(unit.getPackageName().toString().equals("com.personalledger.app"));
                count++;
            }
            check(count == sources.length && diagnostics.getDiagnostics().stream()
                .noneMatch(d -> d.getKind() == Diagnostic.Kind.ERROR));
        }
        System.out.println("PASS Java syntax only: " + sources.length + " source files");

        for (String path : List.of("/", "/index.html", "/?reset=1", "/index.html?reset=1")) {
            check(allowed(ORIGIN + path, false, "openService"));
            for (String op : List.of("showReminder", "openBackup", "saveBackup", "readFile")) {
                check(!allowed(ORIGIN + path, true, op));
            }
        }
        for (String page : List.of("https://unit.invalid/", ORIGIN + ".invalid/", ORIGIN + ":444/",
            ORIGIN + "/other", LEDGER + "#test", LEDGER + "?reset=1", "file:///ledger.html")) {
            check(!allowed(page, true, "init"));
            check(!allowed(page, true, "openBackup"));
        }
        check(!allowed(LEDGER, false, "init") && !allowed(LEDGER, true, "openService"));
        check(allowed(LEDGER, true, "openBackup") && allowed(LEDGER, true, "showReminder"));
        String cloud = "https://unit.invalid";
        String saved = "https://another.invalid/ledger";
        check(service(saved) && !service("http://127.0.0.1:1234"));
        check(cloud.equals(startup(cloud, null, false)));
        check(cloud.equals(startup(cloud, "file:///fixture", false)));
        check(saved.equals(startup(cloud, saved, false)));
        check(startup(cloud, saved, true) == null);
        check(sameService(cloud, cloud + "/?tab=day#home"));
        check(sameService(cloud, "https://UNIT.invalid:443/login"));
        for (String other : List.of("https://unit.invalid.example/", "https://unit.invalid:444/",
            "http://unit.invalid/", "https://test@unit.invalid/", "https://unit.invalid\\@else.invalid",
            "javascript:void(0)", "file:///login", ORIGIN, "intent://test", "about:blank")) {
            check(!sameService(cloud, other));
        }
        for (String target : List.of("file:///test", "intent://test", "https://test@unit.invalid",
            "https://unit.invalid?config", "http://unit.invalid/#x", ORIGIN, ORIGIN + "./",
            "http://unit.invalid:65536", "https:///unit.invalid", "https://unit.invalid\\anything")) {
            check(!service(target));
        }
        check(!jsonName("file.csv") && !jsonName("../a.json") && jsonName("测试.JSON"));
        check("测试".equals(read(new ByteArrayInputStream(bytes("\ufeff测试")))));
        check(read(new ByteArrayInputStream(new byte[LIMIT])).length() == LIMIT);
        rejected(new byte[] { (byte) 0xff }, "INVALID_FILE");
        rejected(new byte[LIMIT + 1], "TOO_LARGE");
        try {
            bytes("元".repeat(LIMIT / 3 + 1));
            throw new AssertionError();
        } catch (Rejected e) { check("TOO_LARGE".equals(e.code)); }
        System.out.println("PASS JVM policies: origins, commands, service URLs, filenames, UTF-8, 5 MiB");
    }
}
