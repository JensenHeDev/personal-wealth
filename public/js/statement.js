import { t } from "./i18n.js";
export const sources = { get wechat() { return t("statement.wechatPay"); }, get alipay() { return t("statement.alipay"); }, get bank() { return t("statement.bank"); } };
export const columns = {
  get currency() { return t("statement.currency"); },
  get date() { return t("statement.transactionDate"); }, get amount() { return t("report.amount"); }, get direction() { return t("statement.direction"); }, get debit() { return t("statement.debit"); }, get credit() { return t("statement.credit"); },
  get party() { return t("statement.counterparty"); }, get item() { return t("statement.itemOrDescription"); }, get type() { return t("statement.category"); }, get status() { return t("statement.transactionStatus"); }, get id() { return t("statement.transactionId"); }, get note() { return t("forms.note"); },
};
const aliases = {
  currency: ["币种","交易币种","货币","货币代码","currency","currencycode","transactioncurrency"],
  date: ["交易时间","交易日期","交易日期时间","交易创建时间","付款时间","记账日期","记账时间","入账日期","入账时间","日期","发生日期","date", "transactiondate","postingdate","postedon","datetime"],
  amount: ["金额","交易金额","交易金额人民币","发生额","交易额","收支金额","人民币金额","amount", "transactionamount","amountcny","amountrmb"],
  direction: ["收支","收支类型","收支方向","借贷标志","借贷方向","借贷","借贷标识","收付标志","资金方向","交易方向","direction", "flow","debitcredit"],
  debit: ["支出","支出金额","借方金额","借方发生额","转出金额","付款金额","取款金额","支取金额","debit", "debitamount","expense"],
  credit: ["收入","收入金额","贷方金额","贷方发生额","转入金额","存入金额","收款金额","存款金额","credit", "creditamount","income"],
  party: ["交易对方","对方户名","对方名称","对方账户名称","对方单位名称","对手户名","对手名称","商户名称","商家名称", "counterparty","merchant","payee"],
  item: ["商品","商品名称","商品说明","交易摘要","摘要","交易说明","用途","交易用途","description", "item","summary","memo"],
  type: ["交易分类","交易类型","交易类别","业务类型","消费分类","分类", "category","transactiontype"],
  status: ["当前状态","交易状态","交易结果","状态","支付状态","status", "transactionstatus"],
  id: ["交易单号","交易订单号","交易号","支付宝交易号","微信支付订单号","交易流水号","流水号","银行流水号","凭证号","订单号", "transactionid","reference","referenceid"],
  note: ["备注","附言","交易附言","备注信息","交易备注", "note","notes","remark","remarks"],
};
const clean = s => s.normalize("NFKC").toLowerCase().replace(/[\s/\\:：_·-]/g, "").replace(/\((?:人民币|元|人民币元|cny|rmb)\)/g,"");
export function mappingFor(cells) {
  const titles = cells.map(clean);
  return Object.fromEntries(Object.entries(aliases).map(([field, labels]) =>
    [field, labels.map(label => titles.indexOf(label)).find(n => n >= 0) ?? -1]));
}
export function detectHeader(rows) {
  let header = 0, best = -1;
  rows.slice(0,100).forEach(({ cells }, index) => {
    const map = mappingFor(cells);
    const score = Object.values(map).filter(n => n >= 0).length + (map.date >= 0 ? 4 : 0) +
      (map.amount >= 0 || map.credit >= 0 || map.debit >= 0 ? 3 : 0);
    if (score > best) { header = index; best = score; }
  });
  const text = rows.slice(0,header+1).flatMap(r => r.cells).join(" ");
  const source = /银行|借方金额|贷方金额|借贷标志/.test(text) ? "bank" :
    /微信支付|财付通|当前状态|微信转账|wechat\s*pay/i.test(text) ? "wechat" :
    /支付宝|交易分类|交易订单号|收\/付款方式|alipay/i.test(text) ? "alipay" : "bank";
  return { header, source, mapping: mappingFor(rows[header]?.cells || []) };
}

const rules = [
  ["dining", /餐饮|午餐|早餐|晚餐|饭店|外卖|咖啡|奶茶|面馆|美食|小吃|食堂|快餐|\b(?:lunch|dinner|breakfast|coffee|restaurant)\b/i],
  ["transport", /交通|出行|公交|地铁|打车|滴滴|加油|停车|高铁|火车|骑行|单车|\b(?:metro|subway|taxi|bus|fuel)\b/i],
  ["housing", /居家|住房|水费|电费|燃气|水电|房租|物业|宽带|\b(?:rent|utilities|electricity)\b/i],
  ["medical", /医院|医疗|药店|药房|挂号|药品|诊所|\b(?:pharmacy|clinic|hospital)\b/i],
  ["entertainment", /休闲|娱乐|游戏|电影|演出|旅游|健身|\b(?:cinema|movies|games)\b/i],
  ["social", /人情|礼金|红包|礼物|\b(?:gifts?)\b/i],
  ["shopping", /购物|百货|超市|商场|便利店|服饰|淘宝|京东|日用|\b(?:shopping|groceries|supermarket)\b/i],
];

function dateOf(raw) {
  const parts = /^(\d{4})(?:[-/.年](\d{1,2})[-/.月](\d{1,2})日?|(\d\d)(\d\d))(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)?$/.exec(raw);
  if (!parts) throw new Error(t("statement.unrecognizedTransactionDate"));
  const date = [parts[1], parts[2] ?? parts[4], parts[3] ?? parts[5]].map(v => v.padStart(2,"0")).join("-");
  const parsed = new Date(date);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0,10) !== date) throw new Error(t("statement.invalidTransactionDate"));
  return date;
}

function cents(value) {
  const num = value.normalize("NFKC").replace(/^(?:人民币|CNY|RMB)\s*/i,"").replace(/^([+-]?)¥\s*/,"$1").replace(/元$/,"").trim();
  const m = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(num);
  if (!m) throw new Error(t("statement.invalidAmountUseAtMost"));
  const n = Number(m[2].replaceAll(",","")) * 100 + Number((m[3] || "").padEnd(2,"0"));
  if (!Number.isSafeInteger(n)) throw new Error(t("statement.amountOutOfRange"));
  return m[1] === "-" ? -n : n;
}
function amountOf(get, map) {
  const sign = get("direction");
  let kind;
  if (map.direction >= 0) {
    if (/^(支出|出账|付款|付|借方?|借记|支|D|DR|expense|debit|outflow)$/i.test(sign)) kind = "expense";
    else if (/^(收入|入账|收款|收|贷方?|贷记|存|C|CR|income|credit|inflow)$/i.test(sign)) kind = "income";
    else throw new Error(t("statement.unknownTransactionDirection"));
  }
  let n;
  if (map.debit >= 0 || map.credit >= 0) {
    const parse = s => !s || s === "-" ? 0 : cents(s);
    const debit = parse(get("debit")), credit = parse(get("credit"));
    if (debit && credit || credit < 0) throw new Error(t("statement.conflictingDebitAndCreditAmounts"));
    n = credit || -Math.abs(debit);
    if (kind && n && (kind === "expense") !== (n < 0)) throw new Error(t("statement.directionConflictsWithDebitOr"));
  } else n = cents(get("amount"));
  if (!n || (n < 0 && kind === "income")) throw new Error(t("statement.zeroAmountOrInconsistentDirection"));
  return { kind: kind || (n < 0 ? "expense" : "income"), amount_cents: Math.abs(n) };
}

async function rowKey(values) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(values)));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export async function parseStatement(rows, { header, source, mapping: map, today, custom = [] }) {
  if (!globalThis.crypto?.subtle) throw new Error(t("statement.openTheLedgerOverHttps"));
  const mapped = Object.values(map).filter(i => i >= 0);
  if (new Set(mapped).size !== mapped.length) throw new Error(t("statement.useEachColumnOnlyOnce"));
  const split = map.debit >= 0 || map.credit >= 0;
  if (map.date < 0 || (map.amount >= 0) === split) throw new Error(t("statement.selectADateAndEither"));
  if (!split && map.direction < 0 && source !== "bank") throw new Error(t("statement.selectADirectionColumnFor"));
  // A manually remapped amount must still honor the currency printed on the
  // original statement. Reject ambiguous headers before looking at any amounts.
  const headings = rows[header].cells.map(clean);
  const currencies = headings.flatMap((name, i) => aliases.currency.includes(name) ? [i] : []);
  if (map.currency >= 0 && !currencies.includes(map.currency)) currencies.push(map.currency);
  if (currencies.length > 1 || ["amount","debit","credit"].some(field =>
    headings.filter(title => aliases[field].includes(title)).length > 1)) {
    throw new Error(t("statement.ambiguous"));
  }
  const foreignHeader = [map.amount, map.debit, map.credit].some(i => {
    if (!(i >= 0)) return false;
    const title = rows[header].cells[i].normalize("NFKC");
    return /[$€£₹₩]|美元|欧元|港币|日元|外币|\b(?!cny|rmb)[a-z]{3}\b|(?:amount|debit|credit|金额)(?!cny|rmb)[a-z]{3}$/i.test(title);
  });
  const data = rows.slice(header + 1);
  if (!data.length) throw new Error(t("statement.noRowsBelowTheHeader"));
  const seen = new Map(), sameAmount = new Map();
  const output = [];
  for (const { line, cells, issue } of data) {
    const get = name => cells[map[name]]?.trim() || "";
    const detail = [...new Set(["party","item","type","note"].map(get).filter(v => v && v !== "/" && v !== "-"))].join(" · ");
    const row = { line_no: line, note: detail.slice(0,200), truncated: detail.length > 200,
      dateText: get("date").slice(0,30), amountText: [get("direction"),get("amount"),get("debit"),get("credit")].filter(Boolean).join(" ").slice(0,40),
      selected: false };
    output.push(row);
    try {
      if (issue) throw new Error(issue);
      if (foreignHeader || currencies.some(i => !/^(?:人民币(?:元)?|元|CNY|RMB|156|yuan|renminbi)$/i.test(cells[i]?.trim()))) {
        throw new Error(t("statement.cnyOnly"));
      }
      if (cells.slice(rows[header].cells.length).some(Boolean)) throw new Error(t("statement.moreFieldsThanColumnHeadings"));
      row.posted_on = dateOf(get("date"));
      if (row.posted_on > today) throw new Error(t("statement.usePlansForFutureDates"));
      const status = get("status");
      if (/退款|退回|退货|冲正|撤销|退费|还款|提现|转账|理财|基金申购|余额宝|充值|\b(?:refund(?:ed)?|reversal|transfers?|repayment|withdrawal|chargeback|top[ -]?up)\b/i.test([status, detail].join(" "))) {
        throw new Error(t("statement.reviewRefundsTransfersAndOther"));
      }
      if (map.status >= 0 && !/^(?:支付成功|交易成功|已收款|对方已收钱|已支付|成功|已完成|交易完成|入账成功|已入账|已到账|已收钱|已存入零钱|已存入余额|已发放|已扣款|已支出|已收|正常|完成|posted|completed|success(?:ful)?|settled|paid)$/i.test(status)) {
        throw new Error(t("statement.unconfirmedTransactionSkipped"));
      }
      Object.assign(row, amountOf(get, map));
      const suggestion = custom.find(r => r.keyword && detail.includes(r.keyword));
      const builtin = rules.find(([, re]) => re.test(detail));
      row.category = row.kind === "income" ? "other" : suggestion?.category || builtin?.[0] || "other";
      row.rule = row.kind === "income" ? "" : suggestion?.keyword || builtin?.[1].exec(detail)[0] || "";
      const id = get("id").replace(/^['’]/,"").trim();
      const hasId = id && !/^[-/]+$/.test(id);
      const time = get("date").match(/(\d{1,2}):(\d\d)(?::(\d\d))?/) || [];
      const identity = hasId ? ["id", id] : ["row", row.posted_on, +time[1] || 0, +time[2] || 0,
        +time[3] || 0, row.kind, row.amount_cents, detail];
      const identityText = JSON.stringify(identity);
      const occurrence = seen.get(identityText) || 0;
      seen.set(identityText, occurrence + 1);
      if (hasId && occurrence) throw new Error(t("statement.duplicateTransactionIdInFile"));
      row.row_key = await rowKey([source, ...identity, occurrence]);
      const key = signature(row);
      row.similarLine = sameAmount.get(key);
      if (!row.similarLine) sameAmount.set(key, line);
    } catch (err) {
      row.issue = err.message;
    }
  }
  return output;
}

function signature(r) {
  return [r.posted_on, r.kind, r.amount_cents].join("/");
}

export function reconcile(rows, dashboard, preserve = false) {
  const active = new Set(dashboard.statementRows.filter(r => r.active).map(r => r.row_key));
  const existing = new Map();
  const add = row => {
    const sig = signature(row);
    if (!existing.has(sig)) existing.set(sig, []);
    existing.get(sig).push(row);
  };
  for (const r of dashboard.expenseRecords) if (r.amount_cents > 0) add({ ...r, posted_on: r.expense_date, kind: "expense" });
  for (const t of dashboard.cashTransactions) if (t.kind === "income" && !t.reversed_on) add(t);
  for (const row of rows) {
    if (row.issue) continue;
    const matches = existing.get(signature(row)) || [];
    const unchanged = row.match_count === matches.length;
    row.match_count = matches.length;
    row.match = matches.find(m => m.note && m.note === row.note) || matches[0];
    row.imported = active.has(row.row_key);
    row.suspect = !!(row.similarLine || row.match);
    row.selected = !row.imported && (preserve && unchanged ? row.selected : !row.suspect);
  }
  return rows;
}

// Only confirmed journal fields leave the browser. No file, filename, raw order
// number, unselected row or mapping is sent to the ledger service.
export function confirmedRows(rows, today, target) {
  return rows.filter(r => r.selected && !r.issue && !r.imported).map(r => ({
    line_no: r.line_no, row_key: r.row_key, kind: r.kind, posted_on: r.posted_on, amount_cents: r.amount_cents,
    category: r.category, note: r.note, match_count: r.match_count, allow_similar: r.suspect,
    mode: target && r.posted_on === today && (target.type === "fund" || r.kind === "expense") ? "account" : "stats",
  }));
}
