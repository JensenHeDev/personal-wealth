(() => {
  const key = "personal_ledger_server_url";
  const input = document.getElementById("server-url");
  const error = document.getElementById("err");
  const button = document.getElementById("btn-go");
  const reset = new URLSearchParams(location.search).get("reset") === "1";
  // 只有原生层能打开独立的账本视图，连接页始终留在本地。
  const embedded = location.hostname === "ledger.localhost" || Boolean(window.Capacitor || window.LedgerPort);
  let saved = "";
  let launch;
  try { saved = serviceUrl(localStorage.getItem(key)); } catch { /* 存储可能被禁用 */ }
  input.value = saved;
  if (embedded) {
    button.disabled = true;
    Promise.resolve(window.ledgerAndroidReady).then((connection) => {
      if (!connection?.openService) {
        error.textContent = "请更新 Android 系统 WebView 后重新打开应用。";
        return;
      }
      launch = connection.openService;
      if (!reset) input.value = serviceUrl(connection.defaultUrl) || saved;
      button.disabled = false;
    });
  } else if (saved && !reset) {
    location.replace(saved);
  }

  input.addEventListener("input", () => {
    error.textContent = "";
    input.removeAttribute("aria-invalid");
  });
  document.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const url = serviceUrl(input.value);
    if (!url || (embedded && !url.startsWith("https://"))) {
      error.textContent = "请输入有效的 HTTPS 网址，去掉登录信息、查询参数和片段。";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    error.textContent = "";
    if (embedded) {
      button.disabled = true;
      button.textContent = "正在连接…";
      const result = await launch(url);
      button.disabled = false;
      button.textContent = "连接账本";
      if (!result.ok) {
        error.textContent = "未能打开账本，请检查服务地址后重试。";
        return;
      }
    }
    // Android 在账本主页面实际加载成功后才由原生层保存地址。
    if (!embedded) {
      try { localStorage.setItem(key, url); } catch { error.textContent = "本机未能保存网址。"; }
      location.replace(url);
    }
  });
})();
