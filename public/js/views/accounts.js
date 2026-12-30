import { mountInvestments } from "./investments.js";
import { decimal } from "../position.js";
import { accountName } from "../modals/bills.js";
import { apiFetch } from "../api.js";
import { CREDIT_CATEGORY_LABELS, FUND_CATEGORY_LABELS, centsToInputYuan, escapeHtml, formatMoney, pnlClass } from "../format.js";
import { icons } from "../icons.js";
import { openCreditModal, openFundModal, openQuickCheckinModal } from "../modals/accounts.js";
import { appActions, state } from "../state.js";
import {
  bindImeSafeSearch,
  bindPaginationEvents,
  bindSafeClick,
  confirmDialog,
  paginateList,
  renderPaginationHtml,
  showToast,
} from "../ui.js";

export function renderAccountsTab(container) {
  const { fundAccounts, creditAccounts, metrics } = state.dashboard;
  const masked = state.masked;

  const creditLedger = c => c.ledger_since
    ? `<div class="ledger-origin">${escapeHtml(c.ledger_since)} 起 · 期初欠款 ${formatMoney(c.opening_cents, { masked })}
        ${c.surplus_cents ? " · 溢缴款 " + formatMoney(c.surplus_cents, { masked }) : ""}</div>`
    : `<button type="button" class="text-action ledger-enable" data-enable-credit="${c.id}">开启流水</button>`;
  const creditCards = creditAccounts.filter((c) => c.category === "credit_card");
  const otherDebts = creditAccounts.filter((c) => c.category !== "credit_card");
  const syncableCount = fundAccounts.filter(
    (f) => Number(f.auto_sync) === 1 && f.ticker && Number(f.shares) > 0
  ).length;
  const catFilter = state.accountCategoryFilter || "all";
  const fundSearch = (state.accountsFundSearch || "").trim().toLowerCase();
  const filteredFunds = fundAccounts.filter((f) => {
    if (catFilter === "stock" && f.category !== "stock") return false;
    if (catFilter === "fund" && f.category !== "fund") return false;
    if (catFilter === "cash" && (f.category === "stock" || f.category === "fund")) return false;
    if (fundSearch) {
      const hay = `${f.name || ""} ${f.ticker || ""} ${FUND_CATEGORY_LABELS[f.category] || ""}`.toLowerCase();
      if (!hay.includes(fundSearch)) return false;
    }
    return true;
  });
  const investTotalCents = metrics.stockBalanceCents + metrics.fundBalanceCents;
  const investRatioPct =
    metrics.totalFundsCents > 0
      ? Math.round((investTotalCents / metrics.totalFundsCents) * 100)
      : 0;
  const creditUtilPct =
    metrics.totalCreditLimitCents > 0
      ? Math.min(100, Math.round((metrics.totalDebtCents / metrics.totalCreditLimitCents) * 100))
      : 0;

  const visibleFunds = filteredFunds;
  const visibleCreditCards = creditCards;

  const stockCount = fundAccounts.filter((f) => f.category === "stock").length;
  const fundCount = fundAccounts.filter((f) => f.category === "fund").length;
  const cashCount = fundAccounts.filter((f) => f.category !== "stock" && f.category !== "fund").length;

  const QUOTE_SOURCE_LABELS = {
    tencent: "腾讯行情",
    sina: "新浪备源",
    eastmoney: "东财备源",
    fundgz: "天天基金",
    pingzhongdata: "天天基金净值",
    sina_fund: "新浪基金备源",
  };

  function renderFundRow(f) {
    const hasPnl = f.category === "stock" || f.category === "fund";
    const isAuto = hasPnl && Number(f.auto_sync) === 1 && f.ticker;
    const nav = Number(f.quote_nav_micros || 0) / 10000;
    const chgPct = Number(f.quote_change_pct || 0);
    const pctCls = chgPct > 0 ? "up" : chgPct < 0 ? "down" : "flat";
    const srcLabel = [QUOTE_SOURCE_LABELS[f.quote_source] || f.quote_source,
      ({estimate:"估值", confirmed:"确认净值", market:"证券行情", manual:"手工盘点", opening:"期初", buy:"买入", sell:"卖出"})[f.price_kind]].filter(Boolean).join(" · ");
    return `
      <div class="account-row">
        <div class="account-main" style="min-width:0;">
          <div class="account-name" style="flex-wrap:nowrap;">
            <span class="acc-name-text" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
            ${
              isAuto
                ? `<span class="ticker-badge num" style="flex-shrink:0;">${escapeHtml(
                    f.ticker.toUpperCase()
                  )}</span>`
                : `<span class="pill pill-neutral" style="padding:1px 8px;font-size:12px;flex-shrink:0;">
                    ${escapeHtml(FUND_CATEGORY_LABELS[f.category] || f.category)}
                  </span>`
            }
          </div>
          ${
            isAuto
              ? `<div class="quote-meta num">
                  <span>持仓 ${masked ? "••••" : decimal(f.shares_micros)} ${f.category === "fund" ? "份" : "股"}</span>
                  ${
                    nav > 0 && !masked
                      ? `<span>${f.category === "fund" ? "净值" : "现价"} ${nav.toFixed(
                          4
                        )}</span>`
                      : ""
                  }
                  ${
                    nav > 0 && !masked && !f.investment_since
                      ? `<span class="quote-pct-chip ${pctCls}">${
                          chgPct > 0 ? "+" : ""
                        }${chgPct.toFixed(2)}%</span>`
                      : ""
                  }
                  ${srcLabel ? `<span>${escapeHtml(srcLabel)} · ${escapeHtml(f.price_day || f.quote_updated_at?.slice(0, 10) || "日期未知")}</span>` : ""}
                </div>`
              : `<div class="account-sub num">更新于 ${escapeHtml(
                  (f.updated_at || "").slice(0, 16)
                )}</div>`
          }
          ${!hasPnl ? f.ledger_since
            ? `<div class="ledger-origin">${escapeHtml(f.ledger_since)} 起 · 期初 ${formatMoney(f.opening_cents, { masked })}</div>`
            : `<button type="button" class="text-action ledger-enable" data-enable-ledger="${f.id}">开启流水</button>` :
            `<button type="button" class="text-action ledger-enable" data-invest="${f.id}">${f.investment_since ? "交易与收益" : "核对投资期初"}</button>`}
        </div>
        <div class="account-right">
          <div>
            <div class="account-amount num">${formatMoney(f.balance_cents, {
              masked,
            })}</div>
            ${
              hasPnl
                ? `<div class="account-pnl num ${pnlClass(f.daily_pnl_cents)}">
                    ${!f.investment_since && !f.daily_pnl_cents ? f.value_change_cents != null ?
                      "市值变化 " + formatMoney(f.value_change_cents,{masked,showSign:true}) : "仅记录市值"
                      : f.pnl_pending && !f.daily_pnl_cents ? "当日待更新" : (f.investment_since ? "今日已记 " : "手工填报 ") + formatMoney(f.daily_pnl_cents, { masked, showSign: true })}
                  </div>`
                : `<div class="account-pnl text-subtle">${f.ledger_since ? "流水账户" : "盘点账户"}</div>`
            }
          </div>
          <div class="account-actions" style="display:flex;gap:8px;">
            <button type="button" class="btn btn-ghost btn-sm" data-edit-fund="${
              f.id
            }" title="${f.ledger_since ? "修改账户名称" : "修改余额与名称"}">${icons.edit}</button>
            <button type="button" ${f.ledger_since || f.investment_since ? "hidden" : ""} class="btn btn-danger-ghost btn-sm" data-del-fund="${
              f.id
            }" title="删除账户">${icons.trash}</button>
          </div>
        </div>
      </div>
    `;
  }

  const groupDefs = [
    {
      key: "stock",
      title: "股票 / 场内 ETF",
      unit: "只",
      hasPnl: true,
      items: visibleFunds
        .filter((f) => f.category === "stock")
        .sort((a, b) => Number(b.balance_cents) - Number(a.balance_cents)),
    },
    {
      key: "fund",
      title: "支付宝 / 公募基金",
      unit: "只",
      hasPnl: true,
      items: visibleFunds
        .filter((f) => f.category === "fund")
        .sort((a, b) => Number(b.balance_cents) - Number(a.balance_cents)),
    },
    {
      key: "cash",
      title: "现金 / 储蓄卡",
      unit: "个",
      hasPnl: false,
      items: visibleFunds
        .filter((f) => f.category !== "stock" && f.category !== "fund")
        .sort((a, b) => Number(b.balance_cents) - Number(a.balance_cents)),
    },
  ].filter((g) => g.items.length > 0);

  const showGrouped = catFilter === "all" && !fundSearch && groupDefs.length > 1;
  const flatSortedFunds = [...visibleFunds].sort(
    (a, b) => Number(b.balance_cents) - Number(a.balance_cents)
  );
  const flatSumBal = flatSortedFunds.reduce((acc, x) => acc + Number(x.balance_cents || 0), 0);
  const flatSumPnl = flatSortedFunds.reduce((acc, x) => acc + Number(x.daily_pnl_cents || 0), 0);
  const flatHasPnl = catFilter === "stock" || catFilter === "fund";

  const fundGroupsHtml =
    visibleFunds.length === 0
      ? `<div class="empty-box" style="padding:24px;">未找到匹配的资金/理财账户</div>`
      : !showGrouped
      ? `<div class="account-list">${flatSortedFunds.map(renderFundRow).join("")}</div>`
      : groupDefs
          .map((g) => {
            const sumBal = g.items.reduce((acc, x) => acc + Number(x.balance_cents || 0), 0);
            const sumPnl = g.items.reduce((acc, x) => acc + Number(x.daily_pnl_cents || 0), 0);
            const collapsed = Boolean(state.collapsedAccountGroups?.[g.key]);
            return `
              <div class="acc-group ${collapsed ? "is-collapsed" : ""}">
                <button type="button" class="acc-group-head" data-toggle-group="${g.key}" aria-expanded="${
                  collapsed ? "false" : "true"
                }">
                  <span style="display:inline-flex;align-items:center;gap:6px;">
                    <span class="acc-group-caret">▾</span>
                    <span>${g.title}</span>
                    <span class="text-subtle num" style="font-weight:500;">(${g.items.length}${g.unit})</span>
                  </span>
                  <span class="num" style="display:inline-flex;align-items:center;gap:10px;">
                    <span style="color:var(--ink);">${formatMoney(sumBal, { masked })}</span>
                    ${
                      g.hasPnl && g.items.some(f=>f.investment_since || f.daily_pnl_cents)
                        ? `<span class="${pnlClass(sumPnl)}" style="font-size:12px;">${formatMoney(
                            sumPnl,
                            { masked, showSign: true }
                          )}</span>`
                        : ""
                    }
                  </span>
                </button>
                ${
                  collapsed
                    ? ""
                    : `<div class="account-list">${g.items.map(renderFundRow).join("")}</div>`
                }
              </div>
            `;
          })
          .join("");

  container.innerHTML = `
    <div class="notice-banner">
      <span>提示：现金与负债手动录入、股票/ETF/支付宝基金可绑定代码一键同步公开行情，绝不索取网银密码或完整卡号。</span>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${
          syncableCount > 0
            ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-sync-market">
                ${icons.refresh} 同步最新行情 (${syncableCount})
              </button>`
            : ""
        }
        <button type="button" class="btn btn-secondary btn-sm" id="acc-quick-btn">
          ${icons.sliders} 一键批量改余额
        </button>
      </div>
    </div>

    <section class="grid-4">
      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">资金与理财总额</div>
        <div class="metric-big num">${formatMoney(metrics.totalFundsCents, { masked })}</div>
        <div class="text-subtle num" style="font-size:12px;margin-top:4px;">共 ${
          fundAccounts.length
        } 个资金账户${metrics.creditSurplusCents ? " · 含溢缴款 " + formatMoney(metrics.creditSurplusCents, { masked }) : ""}</div>
      </div>
      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">投资账户（含证券现金）</div>
        <div class="metric-big num">${formatMoney(investTotalCents, { masked })}</div>
        <div class="text-subtle num" style="font-size:12px;margin-top:4px;">占总资金 ${investRatioPct}% · 自动行情 ${syncableCount} 只</div>
      </div>
      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">${metrics.dailyInvestmentCount ? "今日已记录投资盈亏" : "今日市值变化"}</div>
        <div class="metric-big num">${metrics.dailyInvestmentCount ? formatMoney(metrics.dailyInvestmentPnlCents,{masked,showSign:true}) :
          metrics.referenceCount ? formatMoney(metrics.referenceChangeCents,{masked,showSign:true}) : "—"}</div>
        <div class="text-subtle" style="font-size:12px;margin-top:4px;">${metrics.dailyInvestmentCount ?
          "已记录 "+metrics.dailyInvestmentCount+" 项"+(metrics.staleInvestmentCount ? " · "+metrics.staleInvestmentCount+" 项待核对" : "") :
          metrics.referenceCount ? "没有完整成本，不计为收益" : "等待持仓或当日价格"}</div>
      </div>
      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;display:flex;justify-content:space-between;">
          <span>信用付 / 负债总额</span>
          ${
            metrics.totalCreditLimitCents > 0
              ? `<span class="num">授信使用 ${creditUtilPct}%</span>`
              : ""
          }
        </div>
        <div class="metric-big num ${metrics.totalDebtCents > 0 ? "text-loss" : ""}">${formatMoney(
          metrics.totalDebtCents,
          { masked }
        )}</div>
        <div class="util-bar" style="width:100%;height:5px;margin-top:8px;">
          <div class="util-fill ${creditUtilPct >= 70 ? "high" : ""}" style="width:${creditUtilPct}%"></div>
        </div>
      </div>
    </section>

    <section class="card investment-card" id="investments"></section>

    <div class="grid-2 card-fill-grid" style="align-items:stretch;">
      <!-- 左栏：理财与资金账户 -->
      <section class="card" style="display:flex;flex-direction:column;">
        <div class="card-header">
          <div>
            <h2 class="card-title">理财与资金账户</h2>
            <p class="card-subtitle">
              股票/ETF/支付宝基金支持自动行情估值，现金账户手动维护
            </p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-add-fund">
            ${icons.plus} 添加资金账户
          </button>
        </div>

        <div class="filter-toolbar" style="margin-bottom:12px;">
          <div class="filter-group">
            <button type="button" class="btn ${
              catFilter === "all" ? "btn-primary" : "btn-secondary"
            } btn-sm" data-acc-cat="all" aria-pressed="${catFilter === "all"}">全部 (${fundAccounts.length})</button>
            <button type="button" class="btn ${
              catFilter === "stock" ? "btn-primary" : "btn-secondary"
            } btn-sm" data-acc-cat="stock" aria-pressed="${catFilter === "stock"}">股票/ETF (${stockCount})</button>
            <button type="button" class="btn ${
              catFilter === "fund" ? "btn-primary" : "btn-secondary"
            } btn-sm" data-acc-cat="fund" aria-pressed="${catFilter === "fund"}">公募基金 (${fundCount})</button>
            <button type="button" class="btn ${
              catFilter === "cash" ? "btn-primary" : "btn-secondary"
            } btn-sm" data-acc-cat="cash" aria-pressed="${catFilter === "cash"}">现金/储蓄 (${cashCount})</button>
          </div>
          <input type="search" id="acc-fund-search" aria-label="搜索账户名称或代码" data-search-input class="input input-sm" style="width:146px;" value="${escapeHtml(
            state.accountsFundSearch || ""
          )}" placeholder="搜名称/代码 (/)" />
        </div>

        <div class="scroll-box-accounts">
          ${fundGroupsHtml}
        </div>
        ${
          filteredFunds.length > 0
            ? `<div class="scroll-hint num">
                <span>${
                  !showGrouped
                    ? `小计 <strong style="color:var(--ink-secondary);">${formatMoney(flatSumBal, {
                        masked,
                      })}</strong>${
                        flatHasPnl && flatSortedFunds.some(f=>f.investment_since || f.daily_pnl_cents)
                          ? ` · 当日 <strong class="${pnlClass(flatSumPnl)}">${formatMoney(
                              flatSumPnl,
                              { masked, showSign: true }
                            )}</strong>`
                          : ""
                      }`
                    : `共 ${filteredFunds.length} 个账户`
                }</span>
                <span>${filteredFunds.length > 5 ? "框内上下滑动查看全部" : ""}</span>
              </div>`
            : ""
        }
      </section>

      <!-- 右栏：信用付 / 负债 -->
      <section class="card" style="display:flex;flex-direction:column;">
        <div class="card-header">
          <div>
            <h2 class="card-title">信用付 / 负债</h2>
            <p class="card-subtitle">
              负债总额 <strong class="num ${
                metrics.totalDebtCents > 0 ? "text-loss" : ""
              }">${formatMoney(metrics.totalDebtCents, { masked })}</strong>
              · 总授信 <span class="num">${formatMoney(
                metrics.totalCreditLimitCents,
                { masked }
              )}</span>
              · 总剩余 <span class="num">${formatMoney(
                metrics.totalCreditRemainingCents ?? 0,
                { masked }
              )}</span>（仅展示）
            </p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-add-credit">
            ${icons.plus} 添加信用卡 / 负债
          </button>
        </div>

        <div class="scroll-box-accounts">
        <div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:4px;">
          信用卡（填授权额度与云闪付剩余额度，自动计算欠款）
        </div>
        <div class="text-subtle" style="font-size:12px;margin-bottom:8px;">
          提示：若同一家银行多张卡共享额度，建议合并录一条或只录主卡，避免重复计算欠款。
        </div>
        ${
          creditCards.length === 0
            ? `<div class="empty-box" style="padding:18px;margin-bottom:18px;">暂未添加信用卡，点击右上角「添加信用卡 / 负债」录入多家银行卡片。</div>`
            : `<div class="account-list" style="margin-bottom:20px;">
                ${visibleCreditCards
                  .map((c) => {
                    const remCents = Number(c.remaining_limit_cents ?? 0);
                    const overflowCents = Math.max(0, remCents - Number(c.credit_limit_cents));
                    const util =
                      c.credit_limit_cents > 0
                        ? Math.min(
                            100,
                            Math.round((c.current_debt_cents / c.credit_limit_cents) * 100)
                          )
                        : 0;
                    return `
                      <div class="account-row">
                        <div class="account-main">
                          <div class="account-name">
                            <span>${escapeHtml(c.bank_or_platform)}</span>
                            ${
                              c.card_alias
                                ? `<span class="text-muted" style="font-weight:400;font-size:13px;">· ${escapeHtml(
                                    c.card_alias
                                  )}</span>`
                                : ""
                            }
                          </div>
                          ${creditLedger(c)}
                          <div class="account-sub num">
                            授信 ${formatMoney(c.credit_limit_cents, { masked })}
                            · 剩余额度 <strong style="font-weight:500;color:var(--ink-secondary);">${formatMoney(
                              remCents,
                              { masked }
                            )}</strong>
                            ${c.credit_limit_cents > 0 ? `· 已用 ${util}%` : ""}
                            ${
                              overflowCents > 0
                                ? ` · 超出授信 ${formatMoney(overflowCents, { masked })}`
                                : ""
                            }
                          </div>
                          ${
                            c.credit_limit_cents > 0
                              ? `<div class="util-bar"><div class="util-fill ${
                                  util >= 80 ? "high" : ""
                                }" style="width:${util}%"></div></div>`
                              : ""
                          }
                        </div>
                        <div class="account-right">
                          <div>
                            <div class="account-amount num ${
                              c.current_debt_cents > 0 ? "text-loss" : ""
                            }">${formatMoney(c.current_debt_cents, { masked })}</div>
                            <div class="account-pnl text-subtle">当前欠款</div>
                          </div>
                          <div class="account-actions" style="display:flex;gap:8px;">
                            <button type="button" class="btn btn-ghost btn-sm" data-edit-credit="${
                              c.id
                            }" title="修改剩余额度或授信">${icons.edit}</button>
                            <button type="button" ${c.ledger_since ? "hidden" : ""} class="btn btn-danger-ghost btn-sm" data-del-credit="${
                              c.id
                            }" title="删除卡片">${icons.trash}</button>
                          </div>
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
        }

        <div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:6px;">
          花呗 / 白条 / 其他信用欠款
        </div>
        <div class="account-list">
          ${otherDebts
            .map(
              (c) => `
              <div class="account-row">
                <div class="account-main">
                  <div class="account-name">
                    <span>${escapeHtml(c.bank_or_platform)}</span>
                    <span class="pill pill-neutral" style="padding:1px 8px;font-size:12px;">
                      ${escapeHtml(CREDIT_CATEGORY_LABELS[c.category] || c.category)}
                    </span>
                  </div>
                  ${creditLedger(c)}
                  ${
                    c.card_alias && c.card_alias !== c.bank_or_platform
                      ? `<div class="account-sub">${escapeHtml(c.card_alias)}</div>`
                      : ""
                  }
                </div>
                <div class="account-right">
                  <div>
                    <div class="account-amount num ${
                      c.current_debt_cents > 0 ? "text-loss" : ""
                    }">${formatMoney(c.current_debt_cents, { masked })}</div>
                    <div class="account-pnl text-subtle">当前欠款</div>
                  </div>
                  <div class="account-actions" style="display:flex;gap:8px;">
                    <button type="button" class="btn btn-ghost btn-sm" data-edit-credit="${
                      c.id
                    }" title="编辑欠款">${icons.edit}</button>
                    <button type="button" ${c.ledger_since ? "hidden" : ""} class="btn btn-danger-ghost btn-sm" data-del-credit="${
                      c.id
                    }" title="删除">${icons.trash}</button>
                  </div>
                </div>
              </div>`
            )
            .join("")}
        </div>
        </div>
      </section>
    </div>
  `;

  const investments = container.querySelector("#investments");
  mountInvestments(investments);
  container.querySelectorAll("[data-invest]").forEach(btn => btn.onclick = () => {
    state.investmentId = Number(btn.dataset.invest);
    state.investmentDay = btn.dataset.jumpDay || "";
    delete btn.dataset.jumpDay;
    mountInvestments(investments);
    investments.scrollIntoView({block:"start"});
    investments.querySelector("select").focus({preventScroll:true});
  });
  const syncMarketBtn = container.querySelector("#btn-sync-market");
  if (syncMarketBtn) {
    bindSafeClick(syncMarketBtn, async () => {
      syncMarketBtn.classList.add("is-spinning");
      try {
        const res = await apiFetch("/api/market/sync", {
          method: "POST",
          body: { force: true, revisions: Object.fromEntries(fundAccounts.map(f => [f.id, f.revision])) },
        });
        if (res.failed > 0) {
          showToast(
            `已同步 ${res.synced}/${res.total} 只持仓，${res.failed} 只未更新 · ${res.items.find(i => i.status === "failed")?.reason || "请核对"}`,
            res.synced === 0
          );
        } else {
          showToast(`已同步 ${res.synced} 只持仓行情`);
        }
        await appActions.refreshDashboard();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        syncMarketBtn.classList.remove("is-spinning");
      }
    });
  }

  bindImeSafeSearch(container.querySelector("#acc-fund-search"), (val, pos) => {
    state.accountsFundSearch = val;
    renderAccountsTab(container);
    const nextInput = container.querySelector("#acc-fund-search");
    if (nextInput) {
      nextInput.focus();
      if (pos !== null) nextInput.setSelectionRange(pos, pos);
    }
  });

  container.querySelectorAll("[data-toggle-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-toggle-group");
      if (!state.collapsedAccountGroups) state.collapsedAccountGroups = {};
      state.collapsedAccountGroups[key] = !state.collapsedAccountGroups[key];
      renderAccountsTab(container);
      container.querySelector('[data-toggle-group="' + CSS.escape(key) + '"]')?.focus({ preventScroll: true });
    });
  });

  container.querySelectorAll("[data-acc-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.accountCategoryFilter = btn.getAttribute("data-acc-cat") || "all";
      renderAccountsTab(container);
      container.querySelector('[data-acc-cat][aria-pressed="true"]')?.focus({ preventScroll: true });
    });
  });

  container.querySelector("#acc-quick-btn").addEventListener("click", () => {
    openQuickCheckinModal();
  });

  container.querySelector("#btn-add-fund").addEventListener("click", () => {
    openFundModal();
  });
  container.querySelectorAll("[data-enable-ledger], [data-enable-credit]").forEach(btn => {
    bindSafeClick(btn, async () => {
      if (masked) return showToast("请先显示金额，核对期初余额", true);
      const credit = creditAccounts.find(c => c.id === Number(btn.dataset.enableCredit));
      const fund = fundAccounts.find(f => f.id === Number(btn.dataset.enableLedger));
      const opening = credit ? credit.current_debt_cents : fund.balance_cents;
      const since = state.dashboard.today;
      const ok = await confirmDialog({
        title: "为「" + (credit ? accountName(credit) : fund.name) + "」开启流水？",
        message: `${since} 生效，期初${credit ? "欠款" : "余额"} ${formatMoney(opening)}。请先核对金额。开启后通过记账或盘点差异调整，不能直接覆盖金额或删除账户。已有记录与往日补记不会重复扣款。`,
        confirmText: "确认期初并开启", danger: false,
      });
      if (!ok) return;
      try {
        await apiFetch("/api/cash-ledger", { method: "POST", body: {
          ...(credit ? { credit_id: credit.id, credit_revision: credit.revision } : { fund_id: fund.id, fund_revision: fund.revision }),
          ledger_since: since, opening_yuan: centsToInputYuan(opening),
        } });
        showToast("已开启流水，记一笔时可选择这个账户");
        await appActions.refreshDashboard();
      } catch (err) {
        showToast(err.message, true);
        if (err.status === 409) await appActions.refreshDashboard();
      }
    });
  });
  container.querySelectorAll("[data-edit-fund]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.getAttribute("data-edit-fund"));
      const item = fundAccounts.find((x) => x.id === id);
      if (item) openFundModal(item);
    });
  });
  container.querySelectorAll("[data-del-fund]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-fund");
      const acc = fundAccounts.find((x) => String(x.id) === String(id));
      const ok = await confirmDialog({
        title: `删除资金账户${acc ? `「${acc.name}」` : ""}？`,
        message: "删除后该账户余额将不再计入当前净资产（历史已保存快照不受影响）。",
        confirmText: "确认删除",
      });
      if (!ok) return;
      try {
        await apiFetch(`/api/fund-accounts?id=${id}&revision=${acc.revision}`, { method: "DELETE" });
        showToast("资金账户已删除");
        await appActions.refreshDashboard();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  container.querySelector("#btn-add-credit").addEventListener("click", () => {
    openCreditModal();
  });
  container.querySelectorAll("[data-edit-credit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.getAttribute("data-edit-credit"));
      const item = creditAccounts.find((x) => x.id === id);
      if (item) openCreditModal(item);
    });
  });
  container.querySelectorAll("[data-del-credit]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-credit");
      const acc = creditAccounts.find((x) => String(x.id) === String(id));
      const ok = await confirmDialog({
        title: `删除信用/负债账户${acc ? `「${acc.bank_or_platform}」` : ""}？`,
        message: "删除后该账户欠款将不再计入当前负债总额。",
        confirmText: "确认删除",
      });
      if (!ok) return;
      try {
        await apiFetch(`/api/credit-accounts?id=${id}&revision=${acc.revision}`, { method: "DELETE" });
        showToast("信用账户已删除");
        await appActions.refreshDashboard();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}
