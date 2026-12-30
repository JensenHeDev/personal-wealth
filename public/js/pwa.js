let installPrompt = null;
let installed = false;
let standalone;

function inApp() {
  return installed || standalone?.matches || navigator.standalone === true;
}

// 设置弹窗每次打开时都会重建，避免持有旧表单或在窗口上重复订阅事件。
export function renderInstallOption() {
  const host = document.getElementById("pwa-install");
  if (!host) return;
  const manual = navigator.standalone === false;
  host.hidden = !standalone || inApp() || (!manual && !installPrompt);
  if (host.contains(document.activeElement)) document.getElementById("modal-close")?.focus();
  host.replaceChildren();
  if (host.hidden) return;

  const hint = document.createElement("div");
  hint.className = "form-hint";
  hint.setAttribute("role", "status");
  hint.textContent = "安装后，查看和记录收支仍需连接账本服务。";
  if (!installPrompt) {
    hint.textContent = "在 Safari 中点按“分享”，选择“添加到主屏幕”。" + hint.textContent;
  } else {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-secondary";
    button.style.minHeight = "44px";
    button.textContent = "安装个人账本";
    button.onclick = async () => {
      const prompt = installPrompt;
      if (!prompt || inApp()) return;
      installPrompt = null;
      button.disabled = true;
      try {
        await prompt.prompt();
        const { outcome } = await prompt.userChoice;
        hint.textContent = outcome === "accepted" ? "请按系统提示完成安装。" : "已取消安装。";
      } catch {
        hint.textContent = "无法打开安装提示，请从浏览器菜单尝试安装。";
      }
      button.remove();
      if (hint.isConnected && !host.hidden) {
        hint.tabIndex = -1;
        hint.focus();
      }
    };
    host.append(button);
  }
  host.append(hint);
}

export function initPwa() {
  if (!window.isSecureContext || !("serviceWorker" in navigator) ||
      !["https:", "http:"].includes(location.protocol)) return;

  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
  }, { once: true });

  standalone = window.matchMedia("(display-mode: standalone)");
  standalone.addEventListener?.("change", renderInstallOption);
  window.addEventListener("beforeinstallprompt", (event) => {
    if (inApp() || typeof event.prompt !== "function") return;
    event.preventDefault();
    installPrompt = event;
    renderInstallOption();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    installPrompt = null;
    renderInstallOption();
  });
}
