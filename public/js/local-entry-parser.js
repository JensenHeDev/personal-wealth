// 只解析一条待确认的人民币收支。遇到问题时保留原文，不返回可误用的部分金额。
const digits = "零一二三四五六七八九";
const aliases = {
  〇: "零", 两: "二", 壹: "一", 贰: "二", 叁: "三", 肆: "四", 伍: "五",
  陆: "六", 柒: "七", 捌: "八", 玖: "九", 拾: "十", 佰: "百", 仟: "千",
};
const units = [["亿", 100000000n], ["万", 10000n], ["千", 1000n], ["百", 100n], ["十", 10n]];
const numericChars = "0-9零一二三四五六七八九十百千万亿" + Object.keys(aliases).join("");
// 日期和动词在提取后仍分隔两侧的数字，如“支出一元支出五角”不能合成 1.50。
const separator = "\u0000";
const numberPart = String.raw`[.${numericChars}][.点${numericChars}]*(?:,\d[.点${numericChars}]*)*`;
const moneyPart = new RegExp(String.raw`(?:人民币\s*)?(?:¥\s*)?(${numberPart})(?:\s*([元圆块角毛分])钱?)?`, "gu");

function normalizeDigits(value) {
  return value.replace(/[〇两壹贰叁肆伍陆柒捌玖拾佰仟]/gu, (c) => aliases[c]);
}

function decimalDigits(value) {
  return value.replace(/[零一二三四五六七八九]/gu, (c) => digits.indexOf(c));
}

// 按最大单位拆分，右侧缺位须显式写零，避免把“一百二”猜成 102 或 120。
function integer(value) {
  if (/^\d+$/.test(value)) return BigInt(value);
  if (value.length === 1 && digits.includes(value)) return BigInt(digits.indexOf(value));
  for (const [unit, scale] of units) {
    if (!value.includes(unit)) continue;
    const [left, right, repeated] = value.split(unit);
    if (repeated !== undefined) return null;
    const count = !left && unit === "十" ? 1n : integer(left);
    if (!count || count >= (scale < 10000n ? 10n : 10000n)) return null;
    if (!right) return count * scale;
    const skipped = right.startsWith("零");
    const rest = integer(skipped ? right.slice(1) : right);
    if (!rest || rest >= scale || skipped !== (rest < scale / 10n)) return null;
    return count * scale + rest;
  }
  return null;
}

function yuanCents(number) {
  if (number.includes(",")) {
    if (!/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(number)) return null;
    number = number.replaceAll(",", "");
  }
  const scale = /[.点].+[万亿]$/u.test(number) ? (number.endsWith("万") ? 10000n : 100000000n) : 1n;
  const [whole, fraction, extra] = (scale === 1n ? number : number.slice(0, -1)).split(/[.点]/u);
  if (extra !== undefined) return null;
  const yuan = integer(whole);
  if (yuan === null) return null;
  if (fraction === undefined) return yuan * 100n;
  if (/[万亿]/u.test(whole)) return null;
  const places = decimalDigits(fraction);
  if (!/^\d{1,2}$/.test(places)) return null;
  return (yuan * 100n + BigInt(places.padEnd(2, "0"))) * scale;
}

const place = { 元: 2, 圆: 2, 块: 2, 角: 1, 毛: 1, 分: 0 };

// 金额之外的单位和数字上下文不能静默丢弃，例如“两杯”“五分钟”“三厘”。
function checkAmountContext(head, last, tail, issues) {
  if (/[元圆角毛块分厘点]\s*$/u.test(head) || /^\s*[元圆角毛块分厘点钱]/u.test(tail) ||
      /人民币|¥/u.test(head + tail)) issues.add("INVALID_AMOUNT");
  if (/^\s*(?:多|余|来|出头|起|以内|以外|及?以上|及?以下)/u.test(tail) ||
      (last[2] === "分" && /^\s*钟/u.test(tail))) issues.add("AMBIGUOUS_AMOUNT");
  if (!last[2] && !/¥|人民币/u.test(last[0])) {
    if (/^\s*(?:杯|个|份|件|次|笔|本|张|瓶|斤|克|公斤|公里|人|箱|包|折|套|辆|天|小时|分钟|秒|倍)/u.test(tail) ||
        /[a-z]$/iu.test(head) || /^[a-z]/iu.test(tail) ||
        (!/\d/u.test(last[1]) && /^\p{Script=Han}/u.test(tail))) issues.add("AMBIGUOUS_AMOUNT");
  }
}

function parseAmount(text, issues) {
  const parts = [...text.matchAll(moneyPart)];
  if (!parts.length) {
    issues.add("MISSING_AMOUNT");
    return { text, amountCents: null };
  }
  let cents = 0n;
  let previous;
  for (const part of parts) {
    const [raw, source, unit] = part;
    const number = normalizeDigits(source);
    let position = unit ? place[unit] : 2;
    if (previous) {
      const gap = text.slice(previous.index + previous[0].length, part.index);
      if (gap.trim() || !previous[2] || place[unit] === 2 || /¥|人民币/u.test(raw)) {
        issues.add("MULTIPLE_ENTRIES");
        break;
      }
      if (!unit) {
        // 口语“三块五”“八毛二”，只允许紧接的一位。
        if (gap || !/[块毛角]$/u.test(previous[0])) issues.add("AMBIGUOUS_AMOUNT");
        position = place[previous[2]] - 1;
      }
      if (position >= place[previous[2]] || position < 0) issues.add("INVALID_AMOUNT");
    }
    if (position === 2) {
      const value = yuanCents(number);
      if (value === null || (parts.length > 1 && /[.点]/u.test(number))) issues.add("INVALID_AMOUNT");
      else cents += value;
    } else {
      const digit = decimalDigits(number);
      const allowZero = position === 0 && place[previous?.[2]] === 2 && unit;
      if (!(allowZero ? /^0?\d$/ : /^\d$/).test(digit)) issues.add("INVALID_AMOUNT");
      else cents += BigInt(digit) * (position === 1 ? 10n : 1n);
    }
    previous = part;
  }
  if (!issues.has("MULTIPLE_ENTRIES") && (cents <= 0n || cents > BigInt(Number.MAX_SAFE_INTEGER))) {
    issues.add("INVALID_AMOUNT");
  }
  const first = parts[0], last = parts.at(-1);
  const head = text.slice(0, first.index);
  const tail = text.slice(last.index + last[0].length);
  checkAmountContext(head, last, tail, issues);
  const rest = head + " " + (last[2] ? tail.replace(/^[整正]/u, "") : tail);
  return { text: rest, amountCents: issues.size ? null : Number(cents) };
}

// 只使用显式构造的 UTC 日历。setUTCFullYear 也能正确处理 0001 至 0099 年。
function calendarDay(year, month, day) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (year < 1 || year > 9999 || date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

const offsets = new Map([
  ["大前天", -3], ["前天", -2], ["前晚", -2], ["昨天", -1], ["昨日", -1], ["昨晚", -1], ["昨早", -1],
  ["今天", 0], ["今日", 0], ["今晚", 0], ["今早", 0], ["明天", 1], ["明日", 1], ["明晚", 1], ["明早", 1],
  ["后天", 2], ["大后天", 3],
]);
const datePattern = new RegExp([
  "\\d+[/-]\\d+[/-]\\d+", "\\d+年\\d+月\\d+[日号]?", "\\d+月\\d+[日号]",
  ...offsets.keys(), `[${numericChars}]+天[前后]`,
].join("|"), "gu");
const unsupportedDate = new RegExp(
  String.raw`[${numericChars}]\s*[年月日号]|[上下本这今去明前后]+个?[年月周]|周[一二三四五六日天末]|星期|礼拜|天[前后]|前些天|上次|最近|刚才|\d[/:\-]\d`, "u",
);

function parseDate(text, referenceDate, issues) {
  const base = typeof referenceDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(referenceDate)
    ? calendarDay(...referenceDate.split("-").map(Number)) : null;
  if (!base) issues.add("INVALID_REFERENCE_DATE");
  const matches = text.match(datePattern) ?? [];
  const rest = text.replace(datePattern, separator);
  if (matches.length > 1) issues.add("MULTIPLE_DATES");
  if (unsupportedDate.test(rest)) issues.add("UNSUPPORTED_DATE");
  if (!base || !matches.length) return { text: rest, date: base ? referenceDate : null };
  const token = matches[0];
  let date = base;
  if (offsets.has(token) || /天[前后]$/u.test(token)) {
    let offset = offsets.get(token);
    if (offset === undefined) {
      const days = integer(normalizeDigits(token.slice(0, -2)));
      offset = days && days <= 9999n ? Number(days) * (token.endsWith("前") ? -1 : 1) : NaN;
    }
    date.setUTCDate(date.getUTCDate() + offset);
    if (!(date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999)) date = null;
  } else if (/^\d{4}(-|\/)\d{1,2}\1\d{1,2}$|^\d{4}年\d{1,2}月\d{1,2}[日号]?$/u.test(token)) {
    date = calendarDay(...token.match(/\d+/g).map(Number));
  } else if (/^\d{1,2}月\d{1,2}[日号]$/u.test(token)) {
    date = calendarDay(base.getUTCFullYear(), ...token.match(/\d+/g).map(Number));
  } else date = null;
  if (!date) issues.add("INVALID_DATE");
  return { text: rest, date: date ? date.toISOString().slice(0, 10) : null };
}

const income = /(?:收入|收款|收到|入账|进账|到账|赚到|领到|获得)了?|收了|赚了|领了/gu;
const expense = /(?:支出|开支|花费|花掉|支付|付款|付出|消费|用掉|购买|缴纳|扣款|扣除)了?|花了|付了|用了|买了|扣了/gu;
const shortVerb = new RegExp(String.raw`(?:[收赚付]|(?<![鲜棉烟])花)(?=\s*(?:人民币|¥|[.${numericChars}]))`, "gu");

function parseKind(text, issues) {
  const kinds = new Set();
  function mark(kind) {
    kinds.add(kind);
    return separator;
  }
  const body = text.replace(income, () => mark("income")).replace(expense, () => mark("expense"))
    .replace(shortVerb, (verb) => mark(/[收赚]/u.test(verb) ? "income" : "expense"));
  if (/(?:^|[\s\u0000])买(?!入)/u.test(body)) kinds.add("expense");
  if (!kinds.size) issues.add("MISSING_KIND");
  if (kinds.size > 1) issues.add("AMBIGUOUS_KIND");
  return { text: body, kind: [...kinds][0] };
}

const foreignCurrency = /[$€£]|[美欧港日澳加韩新台]元|美金|美分|[港台泰韩新外]币|英镑|日圆|欧分|刀|USD|HKD|EUR|JPY|GBP/iu;
const uncertain = /约|大概|大致|差不多|左右|上下|不到|至少|至多|几|半|[余多来][元块角毛分]|或|[~～至]/u;
const unsupported = /[?？%％()（）]|没|未|不[是要用收付花买支]|取消|计划|打算|预计|转账|借款|还款|分期|定期|周期性/u;
const multiple = /[\r\n;；]|各|分别|每|\/\s*[天日周月年人次]|[2-9两二三四五六七八九十多]笔|两次/u;


// Currency codes adjacent to a number must not become an apparent CNY note.
const otherCurrencies = new Set((Intl.supportedValuesOf?.("currency") ?? []).filter(code => code !== "CNY"));
// English quick entry accepts one explicit direction and one exact CNY amount.
// Keep the original note's case. An ambiguous sentence stays in the editor.
function englishEntry(input, referenceDate, fail) {
  const direction = /\b(spent|paid|expense|received|earned|income)\b/gi;
  const verbs = [...input.matchAll(direction)];
  if (!verbs.length) return null;
  if (foreignCurrency.test(input) || /\p{Sc}/u.test(input.replaceAll("¥", "")) ||
      /\b(?:won|baht|rupees?|francs?|pesos?|ringgit|dirhams?|roubles?|rubles?|rand|bitcoin|btc|eth)\b/i.test(input) ||
      [...input.matchAll(/\b[a-z]{3}\b/gi)].some(([word]) => otherCurrencies.has(word.toUpperCase()))) {
    return fail(["UNSUPPORTED_EXPRESSION"]);
  }
  if (verbs.length !== 1 || /[\r\n;]|\b(?:each|twice|per|and|plus)\b/i.test(input)) return fail(["MULTIPLE_ENTRIES"]);
  if (/[?%$€£+~−]|\b(?:not|never|didn.t|about|around|approx\w*|roughly|almost|nearly|or|between|over|under|less|more|plan\w*|will|tomorrow|next|last|ago|weekly|monthly|refund\w*|transfer\w*|repay\w*|borrow\w*|lent|dollars?|euros?|pounds?|yen|bucks?|cents?|usd|eur|jpy|hkd|gbp|cad|aud|sgd|inr|usdt)\b/i.test(input)) {
    return fail(["UNSUPPORTED_EXPRESSION"]);
  }
  const issues = new Set();
  const dated = parseDate(input.replace(/\b(today|yesterday)\b/gi, word => word.toLowerCase() === "today" ? "今天" : "昨天"), referenceDate, issues);
  if (issues.size) return fail([...issues]);
  if (dated.date > referenceDate) return fail(["UNSUPPORTED_DATE"]);
  const kind = /^(?:spent|paid|expense)$/i.test(verbs[0][1]) ? "expense" : "income";
  const body = dated.text.replace(direction, " ").replaceAll(separator, " ").trim();
  const amount = /(?:^|\s|:)(?:(?:CNY|RMB|¥)\s*)?(\d+(?:\.\d{1,2})?)(?:\s*(?:CNY|RMB|yuan))?(?=$|[\s,])/i.exec(body);
  if (!amount) return fail(["INVALID_AMOUNT"]);
  const rest = body.slice(0, amount.index) + " " + body.slice(amount.index + amount[0].length);
  if (/\d/.test(rest)) return fail(["MULTIPLE_ENTRIES"]);
  if (/[-¥]|\b(?:cny|rmb|yuan)\b/i.test(rest)) return fail(["AMBIGUOUS_AMOUNT"]);
  const cents = yuanCents(amount[1]);
  if (!cents || cents > BigInt(Number.MAX_SAFE_INTEGER)) return fail(["INVALID_AMOUNT"]);
  const note = rest.replace(/^[\s,:]+|[\s,:]+$/g,"").replace(/^(?:for|on|from)\s+/i,"").replace(/\s+/g," ");
  return {kind, amountCents:Number(cents), date:dated.date, note, issues:[]};
}

/** 解析草稿。调用方提供 YYYY-MM-DD 的账本日，issues 非空时应请求澄清。 */
export function parseLedgerText(text, options) {
  const original = typeof text === "string" ? text.trim() : "";
  const fail = (issues) => ({ kind: null, amountCents: null, date: null, note: original, issues });
  if (!original || original.includes(separator)) return fail(["INVALID_TEXT"]);
  if (original.length > 512) return fail(["TEXT_TOO_LONG"]);
  const issues = new Set();
  const input = original.replace(/[０-９．＋－／]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replaceAll("￥", "¥");
  const english = englishEntry(input, options?.referenceDate, fail);
  if (english) return english;
  const dated = parseDate(input, options?.referenceDate, issues);
  if (multiple.test(dated.text)) issues.add("MULTIPLE_ENTRIES");
  if (uncertain.test(dated.text)) issues.add("AMBIGUOUS_AMOUNT");
  if (/[+\-−负]|\d[eE]\d/u.test(dated.text)) issues.add("INVALID_AMOUNT");
  if (foreignCurrency.test(dated.text) || unsupported.test(dated.text)) {
    issues.add("UNSUPPORTED_EXPRESSION");
  }
  const { text: body, kind } = parseKind(dated.text, issues);
  const parsed = parseAmount(body.replace(/一共|记?一笔|合计|共计|总计|共(?=\s*\u0000)/gu, separator), issues);
  if (issues.size) return fail([...issues]);
  const note = parsed.text.replaceAll(separator, " ").replace(/^[\s,，。:：、]+|[\s,，。:：、]+$/gu, "").replace(/\s+/gu, " ");
  return { kind, amountCents: parsed.amountCents, date: dated.date, note, issues: [] };
}
