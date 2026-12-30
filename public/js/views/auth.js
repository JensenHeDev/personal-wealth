import { apiFetch } from "../api.js";
import { brand, contours } from "../art.js";
import { escapeHtml } from "../format.js";
import { icons } from "../icons.js";
import { serviceInfo } from "../ledger-host.js";
import { appActions, cleanupViewEffects, state, toggleTheme } from "../state.js";
import { appRoot, bindSafeSubmit, showToast } from "../ui.js";

export function renderAuth() {
  cleanupViewEffects();
  const showSwitch = state.allowRegistration && state.hasAnyUser;
  const isReg = state.authMode === "register";
  const service = serviceInfo(location.href, state.masked);

  appRoot.innerHTML = `
    <div class="auth-shell">
      <section class="auth-cover">
        <div class="auth-wordmark">${brand}Personal Ledger</div>
        <div class="auth-intro"><p>个人资产账本</p><strong>看清每一笔，<br>也看见全貌。</strong></div>
        ${contours}
        <div class="auth-caption">${icons.shield} 私人账本 · 独立账户</div>
      </section>
      <button type="button" id="btn-toggle-theme-auth" class="btn btn-ghost auth-theme-toggle">
        <span class="switch-to-light" role="img" aria-label="切换到浅色" title="切换到浅色">${icons.sun}</span>
        <span class="switch-to-dark" role="img" aria-label="切换到深色" title="切换到深色">${icons.moon}</span>
      </button>
      <div class="auth-container">
        <div class="auth-brand">
          <div class="auth-wordmark">${brand}Personal Ledger</div>
          <h1>${isReg ? "创建个人账本" : "欢迎回来"}</h1>
          <div class="ledger-service">
            <strong>${service.label} · <bdi id="login-origin">${escapeHtml(service.address)}</bdi></strong>
            ${state.masked ? '<button type="button" class="btn btn-secondary" id="login-address" aria-controls="login-origin" aria-expanded="false">查看服务地址</button>' : ""}
            ${service.insecure ? '<span class="service-warning">连接未加密，请先确认服务地址。</span>' : ""}
            <span>切换服务不会迁移或合并账本。</span>
          </div>
        </div>
        <div class="auth-card">
          ${
            showSwitch
              ? `<div class="segmented full" style="margin-bottom:20px;">
                  <button type="button" class="segmented-btn ${!isReg ? "active" : ""}" data-auth-mode="login">登录账本</button>
                  <button type="button" class="segmented-btn ${isReg ? "active" : ""}" data-auth-mode="register">注册新账号</button>
                </div>`
              : ""
          }
          <form id="auth-form" style="display:flex;flex-direction:column;gap:14px;">
            <div class="form-field">
              <label class="form-label">用户名</label>
              <input class="input" name="username" required minlength="2" maxlength="32" autocomplete="username" placeholder="请输入用户名" />
            </div>
            <div class="form-field">
              <label class="form-label">密码 ${
                isReg ? '<span class="text-subtle">(至少 8 位)</span>' : ""
              }</label>
              <input class="input" type="password" name="password" required minlength="${
                isReg ? 8 : 1
              }" autocomplete="${
    isReg ? "new-password" : "current-password"
  }" placeholder="请输入密码" />
            </div>
            ${
              isReg
                ? `<div class="form-field">
                    <label class="form-label">确认密码</label>
                    <input class="input" type="password" name="confirmPassword" required minlength="8" autocomplete="new-password" placeholder="再次输入密码" />
                  </div>`
                : ""
            }
            <div id="auth-error"></div>
            <button type="submit" class="btn btn-primary" style="width:100%;padding:10px 16px;margin-top:4px;">
              ${isReg ? "创建私有账本并进入" : "进入资产仪表盘"}
            </button>
          </form>
        </div>

        <div class="auth-footnote">
          ${icons.shield} 请勿填写银行卡号、网银密码或验证码
        </div>
      </div>
    </div>
  `;

  const reveal = document.getElementById("login-address");
  if (reveal) reveal.onclick = () => {
    const shown = reveal.getAttribute("aria-expanded") === "true";
    document.getElementById("login-origin").textContent = serviceInfo(location.href, shown).address;
    reveal.setAttribute("aria-expanded", String(!shown));
    reveal.textContent = shown ? "查看服务地址" : "隐藏服务地址";
  };
  const themeButton = document.getElementById("btn-toggle-theme-auth");
  themeButton.onclick = toggleTheme;
  appRoot.querySelectorAll(".form-field").forEach((group, index) => {
    const input = group.querySelector("input");
    input.id = "auth-field-" + index;
    group.querySelector("label").htmlFor = input.id;
  });

  appRoot.querySelectorAll("[data-auth-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.authMode = btn.getAttribute("data-auth-mode");
      renderAuth();
    });
  });

  const form = document.getElementById("auth-form");
  const errBox = document.getElementById("auth-error");
  bindSafeSubmit(
    form,
    async () => {
      errBox.innerHTML = "";
      const fd = new FormData(form);
      const username = String(fd.get("username") || "").trim();
      const password = String(fd.get("password") || "");
      const confirmPassword = String(fd.get("confirmPassword") || "");

      if (isReg && password !== confirmPassword) {
        errBox.innerHTML = `<div class="error-box">两次输入的密码不一致</div>`;
        return;
      }

      try {
        await apiFetch(isReg ? "/api/auth/register" : "/api/auth/login", {
          method: "POST",
          body: { username, password },
        });
        state.authenticated = true;
        state.hasAnyUser = true;
        await appActions.loadRoute();
      } catch (err) {
        errBox.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
      }
    },
    "正在验证…"
  );
}
