import { t } from "../i18n.js";
import { applyMessages, languagePicker } from "../language.js";
import { apiFetch } from "../api.js";
import { brand, contours } from "../art.js";
import { escapeHtml } from "../format.js";
import { icons } from "../icons.js";
import { serviceInfo, serviceLabelKey } from "../ledger-host.js";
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
        <div class="auth-intro"><p data-msg="auth.tagline"></p><strong><span data-msg="auth.intro"></span><br><span data-msg="auth.outlook"></span></strong></div>
        ${contours}
        <div class="auth-caption">${icons.shield} <span data-msg="auth.private"></span></div>
      </section>
      <button type="button" id="btn-toggle-theme-auth" class="btn btn-ghost auth-theme-toggle">
        <span class="switch-to-light" role="img" data-msg-aria-label="theme.lightAction" data-msg-title="theme.lightAction">${icons.sun}</span>
        <span class="switch-to-dark" role="img" data-msg-aria-label="theme.darkAction" data-msg-title="theme.darkAction">${icons.moon}</span>
      </button>
      <div class="auth-container">
        <div class="auth-brand">
          <div class="auth-wordmark">${brand}Personal Ledger</div>
          <h1 data-msg="${isReg ? "auth.create" : "auth.welcome"}"></h1>
          ${languagePicker("auth-language")}
          <div class="ledger-service">
            <strong><span data-msg="${serviceLabelKey(location.href)}"></span> · <bdi id="login-origin"${state.masked ? ' data-msg="service.hidden"' : ""}>${escapeHtml(service.address)}</bdi></strong>
            ${state.masked ? '<button type="button" class="btn btn-secondary" id="login-address" aria-controls="login-origin" aria-expanded="false" data-msg="service.show"></button>' : ""}
            ${service.insecure ? '<span class="service-warning" data-msg="service.insecure"></span>' : ""}
            <span data-msg="service.switch"></span>
          </div>
        </div>
        <div class="auth-card">
          ${
            showSwitch
              ? `<div class="segmented full" style="margin-bottom:20px;">
                  <button type="button" class="segmented-btn ${!isReg ? "active" : ""}" data-auth-mode="login" data-msg="auth.login"></button>
                  <button type="button" class="segmented-btn ${isReg ? "active" : ""}" data-auth-mode="register" data-msg="auth.register"></button>
                </div>`
              : ""
          }
          <form id="auth-form" style="display:flex;flex-direction:column;gap:14px;">
            <div class="form-field">
              <label class="form-label" data-msg="auth.username"></label>
              <input class="input" name="username" required minlength="2" maxlength="32" autocomplete="username" data-msg-placeholder="auth.enterUsername" />
            </div>
            <div class="form-field">
              <label class="form-label"><span data-msg="auth.password"></span> ${
                isReg ? '<span class="text-subtle" data-msg="auth.minimum"></span>' : ""
              }</label>
              <input class="input" type="password" name="password" required minlength="${
                isReg ? 8 : 1
              }" autocomplete="${
    isReg ? "new-password" : "current-password"
  }" data-msg-placeholder="auth.enterPassword" />
            </div>
            ${
              isReg
                ? `<div class="form-field">
                    <label class="form-label" data-msg="auth.confirm"></label>
                    <input class="input" type="password" name="confirmPassword" required minlength="8" autocomplete="new-password" data-msg-placeholder="auth.repeat" />
                  </div>`
                : ""
            }
            <div id="auth-error" role="alert"></div>
            <button type="submit" class="btn btn-primary" style="width:100%;padding:10px 16px;margin-top:4px;">
              <span data-msg="${isReg ? "auth.start" : "auth.open"}"></span>
            </button>
          </form>
        </div>

        <div class="auth-footnote">
          ${icons.shield} <span data-msg="auth.safety"></span>
        </div>
      </div>
    </div>
  `;

  applyMessages(appRoot);
  const reveal = document.getElementById("login-address");
  if (reveal) reveal.onclick = () => {
    const shown = reveal.getAttribute("aria-expanded") === "true";
    const origin = document.getElementById("login-origin");
    if (shown) origin.dataset.msg = "service.hidden";
    else delete origin.dataset.msg;
    origin.textContent = serviceInfo(location.href, shown).address;
    reveal.setAttribute("aria-expanded", String(!shown));
    reveal.dataset.msg = shown ? "service.show" : "service.hide";
    reveal.textContent = t(reveal.dataset.msg);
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
        errBox.innerHTML = `<div class="error-box" data-msg="auth.mismatch">${t("auth.mismatch")}</div>`;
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
    () => t("auth.checking")
  );
}
