package com.personalledger.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;
import static com.personalledger.app.LedgerPolicy.*;

// 在生成的 MainActivity 中于 super.onCreate 之前 registerPlugin(LedgerShell.class)。
// 不声明 @PluginMethod。每条消息必须具有 WebKit 提供的来源、主帧标志及该文档的回复通道。
@CapacitorPlugin(name = "LedgerShell")
public final class LedgerShell extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private WebView web;
    private LedgerWindow ledger;
    private SharedPreferences preferences;
    private String preset;
    private LedgerActions actions;
    private boolean bundled;
    private String launch;
    private String page;
    private volatile JavaScriptReplyProxy client;
    private int backId;
    private int waiting;
    private ActivityResultLauncher<Intent> documents;
    private ActivityResultLauncher<String> permission;
    private Job job;

    @Override public void load() {
        web = getBridge().getWebView();
        applyInsets();
        String server = getBridge().getConfig().getServerUrl();
        String[] navigation = getBridge().getConfig().getAllowNavigation();
        if ((server != null && !server.isEmpty()) || (navigation != null && navigation.length != 0)) return;

        try (InputStream asset = getContext().getAssets().open("public/ledger.html")) {
            bundled = asset.read() != -1;
        } catch (IOException ignored) { bundled = false; }
        actions = new LedgerActions(getActivity());
        documents = getActivity().registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), this::picked);
        permission = getActivity().registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            if (job != null && "showReminder".equals(job.action)) remind(job, granted);
        });
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { back(); }
        });
        preferences = getContext().getSharedPreferences("ledger-connection", Activity.MODE_PRIVATE);
        preset = getConfig().getString("defaultUrl", "");
        launch = LedgerActions.consume(getActivity().getIntent(), bundled);
        actions.shortcuts(bundled);
        String address = startup(preset, preferences.getString("service", null), "open-settings".equals(launch));
        // 先覆盖本地设置页，冷启动时不显示网址表单，也不依赖网页模拟一次点击。
        if (!bundled && address != null) openLedger(address);
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(web, "LedgerPort", Collections.singleton(ORIGIN),
            (view, message, source, top, reply) -> {
                if (view != web || !top || !ORIGIN.equals(source.toString())) return;
                try { receive(reply, message.getData()); } catch (JSONException | RuntimeException | StackOverflowError ignored) {
                    // 不把消息正文、地址或底层异常送入日志。
                }
            });
    }

    private void openLedger(String address) {
        if (ledger != null) return;
        ledger = new LedgerWindow(web, address,
            () -> preferences.edit().putString("service", address).apply(),
            () -> {
                closeLedger();
                launch = "connection-error";
                deliverLaunch();
            });
    }

    private void closeLedger() {
        if (ledger != null) ledger.close();
        ledger = null;
    }

    private void applyInsets() {
        WindowCompat.setDecorFitsSystemWindows(getActivity().getWindow(), false);
        ViewCompat.setOnApplyWindowInsetsListener(web, (view, insets) -> {
            Insets safe = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            ViewGroup.MarginLayoutParams params = (ViewGroup.MarginLayoutParams) view.getLayoutParams();
            if (params.leftMargin != safe.left || params.topMargin != safe.top
                || params.rightMargin != safe.right || params.bottomMargin != safe.bottom) {
                params.setMargins(safe.left, safe.top, safe.right, safe.bottom);
                view.setLayoutParams(params);
                if (ledger != null) ledger.syncMargins();
            }
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(web);
    }

    @Override public Boolean shouldOverrideLoad(Uri url) {
        return !allowed(url.toString(), bundled, "init");
    }

    private boolean current(JavaScriptReplyProxy reply) {
        return reply != null && reply == client && page.equals(web.getUrl()) && !getActivity().isDestroyed();
    }

    private void send(JSONObject message) {
        if (!current(client)) return;
        try { client.postMessage(message.toString()); } catch (RuntimeException ignored) { client = null; }
    }

    private void result(int id, String code, Object value) {
        try {
            send(new JSONObject().put("id", id).put("ok", code == null).put("code", code).put("value", value));
        } catch (JSONException ignored) { }
    }

    private void receive(JavaScriptReplyProxy reply, String raw) throws JSONException {
        if (raw == null || raw.length() > 2 * LIMIT + 256) return;
        JSONObject message = new JSONObject(raw);
        int id = message.getInt("id");
        String action = message.getString("action");
        String url = web.getUrl();
        if ("release".equals(action)) {
            if (client == reply) {
                client = null;
                waiting = 0;
            }
            return;
        }
        if ("cancel".equals(action)) {
            if (current(reply) && job != null && job.owner == reply && job.id == id) job.cancelled = true;
            return;
        }
        if (id < 1 || !allowed(url, bundled, action)) return;
        if ("init".equals(action) && message.length() == 2) {
            page = url;
            client = reply;
            waiting = 0;
            if (connection(page)) {
                result(id, null, startup(preset, preferences.getString("service", null), false));
            } else {
                result(id, null, new JSONObject().put("onNativeAction", true)
                    .put("showReminder", actions.reminderSupported()).put("openBackup", true).put("saveBackup", true));
            }
            deliverLaunch();
            return;
        }
        if (!current(reply)) return;
        if ("backResult".equals(action)) {
            if (id == waiting) finishBack(id, message.optBoolean("handled"));
            return;
        }
        if (ledger != null || !getActivity().hasWindowFocus()) { result(id, "PERMISSION_DENIED", null); return; }
        if (job != null) { result(id, "BUSY", null); return; }
        boolean save = "saveBackup".equals(action);
        boolean open = "openService".equals(action);
        if (message.length() != (open || save ? 3 : 2) || (save && !(message.opt("text") instanceof String))
            || (open && !service(message.optString("url")))) {
            result(id, "INVALID_PAYLOAD", null);
            return;
        }
        Job task = job = new Job(id, action, reply);
        try {
            if (open) {
                openLedger(message.getString("url"));
                task.end(null, null);
            } else if ("showReminder".equals(action)) {
                if (!actions.reminderSupported()) task.end("UNSUPPORTED", null);
                else if (actions.needsPermission()) permission.launch(Manifest.permission.POST_NOTIFICATIONS);
                else remind(task, true);
            } else if (save) {
                String text = message.getString("text");
                io.execute(() -> {
                    try {
                        task.data = bytes(text);
                        LedgerDocuments.validate(text);
                        main.post(() -> pick(task));
                    } catch (Rejected e) { main.post(() -> task.end(e.code, null)); }
                });
            } else pick(task);
        } catch (RuntimeException e) { task.end(error(e), null); }
    }

    private static String error(Exception e) {
        if (e instanceof SecurityException) return "PERMISSION_DENIED";
        if (e instanceof ActivityNotFoundException) return "UNSUPPORTED";
        if (e instanceof Rejected) return ((Rejected) e).code;
        return "FAILED";
    }

    private final class Job {
        final int id;
        final String action;
        final JavaScriptReplyProxy owner;
        volatile boolean cancelled;
        byte[] data;
        Job(int id, String action, JavaScriptReplyProxy owner) {
            this.id = id;
            this.action = action;
            this.owner = owner;
        }
        void end(String code, Object value) {
            if (job != this) return;
            job = null;
            data = null;
            if (!cancelled && current(owner)) result(id, code, value);
        }
    }

    private void remind(Job task, boolean granted) {
        try { task.end(granted && !task.cancelled && current(task.owner) ? actions.remind() : "PERMISSION_DENIED", null); }
        catch (RuntimeException e) { task.end(error(e), null); }
    }

    private void pick(Job task) {
        if (task.cancelled || !current(task.owner)) { task.end("PERMISSION_DENIED", null); return; }
        try { documents.launch(LedgerDocuments.picker(task.data != null)); }
        catch (RuntimeException e) { task.end(error(e), null); }
    }

    private void picked(ActivityResult response) {
        Job task = job;
        if (task == null || "showReminder".equals(task.action)) return;
        if (task.cancelled || !current(task.owner)) { task.end("PERMISSION_DENIED", null); return; }
        if (response.getResultCode() != Activity.RESULT_OK) { task.end("CANCELLED", null); return; }
        Intent data = response.getData();
        if (data == null || data.getClipData() != null || data.getData() == null
            || !android.provider.DocumentsContract.isDocumentUri(getContext(), data.getData())) {
            task.end("INVALID_FILE", null);
            return;
        }
        io.execute(() -> {
            try {
                String text = LedgerDocuments.transfer(getContext().getContentResolver(), data.getData(), task.data,
                    () -> !task.cancelled && client == task.owner);
                main.post(() -> task.end(null, text));
            } catch (IOException | RuntimeException e) { main.post(() -> task.end(error(e), null)); }
        });
    }

    @Override protected void handleOnNewIntent(Intent intent) {
        String action = LedgerActions.consume(intent, bundled);
        if (action == null) return;
        if ("open-settings".equals(action)) closeLedger();
        launch = action;
        deliverLaunch();
    }

    private void deliverLaunch() {
        if (launch == null || !current(client)) return;
        if (connection(page) && bundled) {
            web.loadUrl(LEDGER);
            return;
        }
        event(launch, 0);
        launch = null;
    }

    private void event(String name, int id) {
        try { send(new JSONObject().put("event", name).put("id", id)); } catch (JSONException ignored) { }
    }

    private void back() {
        if (ledger != null) {
            if (!ledger.back()) getActivity().moveTaskToBack(true);
            return;
        }
        if (waiting != 0) return;
        int id = waiting = ++backId;
        if (!current(client)) { finishBack(id, false); return; }
        event("back", id);
        main.postDelayed(() -> finishBack(id, false), 500);
    }

    private void finishBack(int id, boolean handled) {
        if (waiting != id) return;
        waiting = 0;
        if (!handled) getActivity().moveTaskToBack(true);
    }

    @Override protected void handleOnPause() { if (ledger != null) ledger.pausePage(); }
    @Override protected void handleOnResume() { if (ledger != null) ledger.resumePage(); }

    @Override protected void handleOnDestroy() {
        closeLedger();
        client = null;
        waiting = 0;
        job = null;
        main.removeCallbacksAndMessages(null);
        io.shutdownNow();
    }
}
