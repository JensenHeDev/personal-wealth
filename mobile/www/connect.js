(() => {
  const key = "personal_ledger_server_url";
  const input = document.getElementById("server-url");
  const error = document.getElementById("err");
  const button = document.getElementById("btn-go");
  const reset = new URLSearchParams(location.search).get("reset") === "1";
  // 即使系统 WebView 太旧、插件缺失或初始化失败，也不能回退到 WebView 内跳转。
  const embedded = location.hostname === "ledger.localhost" || Boolean(window.Capacitor || window.LedgerPort);
  let saved = "";
  let launch;
  try { saved = serviceUrl(localStorage.getItem(key)); } catch { /* 存储可能被禁用 */ }
  input.value = saved;
  if (embedded) {
    button.textContent = "保存并在外部打开";
    document.querySelector(".hint").textContent = "网址保存在本机。系统浏览器中的账本无法调用应用内的文件和提醒功能。";
    button.disabled = true;
    Promise.resolve(window.ledgerAndroidReady).then((connection) => {
      if (!connection?.openService) {
        error.textContent = "当前版本无法安全打开网址，请使用系统浏览器。";
        return;
      }
      launch = connection.openService;
      if (!input.value && !reset) input.value = serviceUrl(connection.defaultUrl);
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
    if (!url) {
      error.textContent = "请输入有效的 HTTP(S) 网址，去掉登录信息、查询参数和片段。";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    error.textContent = "";
    if (embedded) {
      button.disabled = true;
      const result = await launch(url);
      button.disabled = false;
      if (!result.ok) {
        error.textContent = "未能打开网址，请确认系统有可用的浏览器后重试。";
        return;
      }
    }
    try { localStorage.setItem(key, url); } catch { error.textContent = "本机未能保存网址。"; }
    if (!embedded) location.replace(url);
  });
})();
