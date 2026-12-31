package com.personalledger.app;

import android.annotation.SuppressLint;
import android.graphics.Bitmap;
import android.net.http.SslError;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import static com.personalledger.app.LedgerPolicy.*;

// 远端账本有自己的页面栈，不注册 Capacitor、LedgerPort 或任何 JavaScript 接口。
final class LedgerWindow extends FrameLayout {
    private final WebView settings;
    private final WebView ledger;
    private final ProgressBar loading;
    private final Runnable failed;
    private boolean closed;
    private boolean ready;
    private final Runnable timeout = this::fail;

    @SuppressLint("SetJavaScriptEnabled")
    LedgerWindow(WebView settings, String address, Runnable connected, Runnable failed) {
        super(settings.getContext());
        if (!service(address)) throw new IllegalArgumentException();
        this.settings = settings;
        this.failed = failed;
        ledger = new WebView(getContext());
        WebSettings prefs = ledger.getSettings();
        prefs.setJavaScriptEnabled(true);
        prefs.setDomStorageEnabled(true);
        prefs.setAllowFileAccess(false);
        prefs.setAllowContentAccess(false);
        prefs.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        prefs.setJavaScriptCanOpenWindowsAutomatically(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(ledger, false);
        ledger.setWebChromeClient(new WebChromeClient());
        ledger.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !sameService(address, url);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !sameService(address, request.getUrl().toString());
            }
            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                if (!sameService(address, url)) {
                    view.stopLoading();
                    fail();
                }
            }
            @Override public void onPageCommitVisible(WebView view, String url) {
                if (closed || ready || !sameService(address, url)) return;
                ready = true;
                removeCallbacks(timeout);
                loading.setVisibility(GONE);
                connected.run();
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) fail();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) fail();
            }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                if (address.equals(error.getUrl()) || java.util.Objects.equals(error.getUrl(), view.getUrl())) fail();
            }
        });
        addView(ledger, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        loading = new ProgressBar(getContext());
        loading.setContentDescription(getContext().getString(R.string.ledger_loading));
        addView(loading, new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        ViewGroup parent = (ViewGroup) settings.getParent();
        parent.addView(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        settings.setVisibility(View.INVISIBLE);
        syncMargins();
        ledger.requestFocus();
        postDelayed(timeout, 25000);
        ledger.loadUrl(address);
    }

    void syncMargins() {
        ViewGroup.MarginLayoutParams from = (ViewGroup.MarginLayoutParams) settings.getLayoutParams();
        ViewGroup.MarginLayoutParams to = (ViewGroup.MarginLayoutParams) getLayoutParams();
        to.setMargins(from.leftMargin, from.topMargin, from.rightMargin, from.bottomMargin);
        setLayoutParams(to);
    }

    private void fail() {
        if (!closed) post(() -> { if (!closed) failed.run(); });
    }

    boolean back() {
        if (!ready || !ledger.canGoBack()) return false;
        ledger.goBack();
        return true;
    }

    void pausePage() { ledger.onPause(); }
    void resumePage() { ledger.onResume(); }

    void close() {
        closed = true;
        removeCallbacks(timeout);
        ledger.stopLoading();
        ((ViewGroup) getParent()).removeView(this);
        removeView(ledger);
        ledger.destroy();
        settings.setVisibility(View.VISIBLE);
    }
}
