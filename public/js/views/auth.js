import { apiFetch } from "../api.js";
import { mountMagneticDotField } from "../effects.js";
import { escapeHtml } from "../format.js";
import { icons } from "../icons.js";
import { appActions, cleanupViewEffects, setEffectCleanup, state, toggleTheme } from "../state.js";
import { appRoot, bindSafeSubmit, showToast } from "../ui.js";

export function renderAuth() {
  cleanupViewEffects();
  const showSwitch = state.allowRegistration && state.hasAnyUser;
  const isReg = state.authMode === "register";

  appRoot.innerHTML = `
    <div class="auth-shell">
      <canvas id="auth-dot-field" class="auth-dot-field" aria-hidden="true"></canvas>
      <button type="button" id="btn-toggle-theme-auth" class="btn btn-ghost auth-theme-toggle" title="${
        state.theme === "dark" ? "切换到白天模式" : "切换到黑夜模式"
      }">
        ${state.theme === "dark" ? icons.sun : icons.moon}
      </button>
      <div class="auth-container">
        <div class="auth-brand">
          <div class="auth-logo">${icons.shield}</div>
          <h1>Personal Ledger</h1>
          <p>${
            !state.hasAnyUser
              ? "首次启用 · 创建你的私有个人资产账本"
              : "清爽、可信、克制的个人每日财务仪表盘"
          }</p>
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
          密码采用 Scrypt 加盐哈希存储 · 会话经 HttpOnly 安全保护<br/>
          不采集网银密码、短信验证码或完整银行卡号
        </div>
      </div>
    </div>
  `;

  document.getElementById("btn-toggle-theme-auth").addEventListener("click", toggleTheme);
  setEffectCleanup("authField", mountMagneticDotField(document.getElementById("auth-dot-field")));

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
        await appActions.refreshDashboard();
      } catch (err) {
        errBox.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
      }
    },
    "正在验证…"
  );
}
