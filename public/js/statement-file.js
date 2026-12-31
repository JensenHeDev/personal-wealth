import { t, translator } from "./i18n.js";
const maxBytes = 8 * 1024 * 1024;
const maxRows = 5000;
const maxCols = 100;
const limitError = t => new Error(t("statement.splitSheetsLargerThan5"));

function decode(bytes, encoding, t) {
  const codecs = encoding !== "auto" ? [encoding] :
    bytes[0] === 255 && bytes[1] === 254 ? ["utf-16le"] :
    bytes[0] === 254 && bytes[1] === 255 ? ["utf-16be"] : ["utf-8", "gb18030"];
  for (const codec of codecs) {
    try {
      const text = new TextDecoder(codec, { fatal: true }).decode(bytes);
      if (!text.includes("\0")) return { text, encoding: codec };
    } catch { /* Try the other local decoder. */ }
  }
  throw new Error(t("statement.chooseTheCorrectEncodingOr"));
}

export function readCSV(text, tr = t) {
  // Ignore short preambles and trailing tabs used to preserve order numbers.
  const sample = text.slice(0, 65536).split(/\r\n?|\n/).slice(0, 100);
  const score = sep => sample.reduce((max, line) => Math.max(max, line.trimEnd().split(sep).length), 0);
  const delimiter = [",", "\t", ";"].sort((a,b) => score(b) - score(a))[0];
  const rows = [];
  let cells = [], cell = "", quoted = false, closed = false, line = 1, start = 1;
  const push = () => {
    if (cells.length >= maxCols) throw limitError(tr);
    cells.push(cell.trim());
    cell = "";
    closed = false;
  };
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === "\r" || c === "\n" || c === undefined) {
      if (c === "\r" && text[i+1] === "\n") i++;
      if (quoted) {
        if (c === undefined) throw new Error(`${tr("statement.row")} ` + start + ` ${tr("statement.hasAnUnclosedQuote")}`);
        cell += "\n";
      } else {
        push();
        if (cells.some(Boolean)) rows.push({ line: start, cells });
        if (rows.length > maxRows) throw limitError(tr);
        cells = [];
        start = line + 1;
      }
      line++;
    } else if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i+1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === delimiter) push();
    else if (closed && !/\s/.test(c)) throw new Error(`${tr("statement.row")} ` + start + ` ${tr("statement.hasExtraTextAfterA")}`);
    else if (c === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else cell += c;
  }
  return rows;
}

// Bound normal ZIP expansion before handing an XLSX workbook to the local reader.
function checkZip(bytes, t) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) !== 0x06054b50) continue;
    let offset = view.getUint32(i + 16, true), size = 0;
    const count = view.getUint16(i + 10, true);
    for (let n = 0; n < count; n++) {
      if (offset + 46 > i || view.getUint32(offset, true) !== 0x02014b50) throw new Error(t("statement.damagedWorkbookDirectory"));
      size += view.getUint32(offset + 24, true);
      if (size > 48 * 1024 * 1024) throw new Error(t("statement.workbookExceeds48MbWhen"));
      offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return;
  }
  throw new Error(t("statement.incompleteWorkbookExportItAgain"));
}

async function excel(bytes, sheetIndex, t) {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) checkZip(bytes, t);
  else if (bytes[0] !== 0xd0 || bytes[1] !== 0xcf) throw new Error(t("statement.chooseAnXlsOrXlsx"));
  const XLSX = await import("../vendor/sheetjs/xlsx.mjs");
  if (bytes[0] === 0xd0) XLSX.set_cptable(await import("../vendor/sheetjs/dist/cpexcel.full.mjs"));
  let book;
  try {
    book = XLSX.read(bytes, { type: "array", cellHTML: false, cellNF: true, cellFormula: true,
      sheetRows: maxRows + 1, sheets: sheetIndex, bookVBA: false, WTF: false });
  } catch { throw new Error(t("statement.damagedOrEncryptedFileSave")); }
  const sheets = book.SheetNames, sheet = book.Sheets[sheets[sheetIndex]];
  if (!sheet) throw new Error(t("statement.sheetMissing"));
  const rows = [];
  if (sheet["!ref"]) {
    const { s, e } = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"]);
    if (e.r >= maxRows || e.c >= maxCols) throw limitError(t);
    for (let r = s.r; r <= e.r; r++) {
      const cells = [];
      let issue = "";
      for (let c = 0; c <= e.c; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })];
        if (cell?.f || cell?.t === "e") issue = t("statement.containsAFormulaOrError");
        let value = cell?.v ?? "";
        if (cell?.t === "n" && XLSX.SSF.is_date(cell.z || "")) {
          const d = XLSX.SSF.parse_date_code(value, { date1904: !!book.Workbook?.WBProps?.date1904 });
          const pad = n => String(n).padStart(2, "0");
          if (d) value = `${d.y}-${pad(d.m)}-${pad(d.d)} ${pad(d.H)}:${pad(d.M)}:${pad(d.S)}`;
        }
        cells.push(String(value).trim());
      }
      if (issue || cells.some(Boolean)) rows.push({ line: r + 1, cells, issue });
    }
  }
  return { rows, sheets, sheetIndex, encoding: "Excel" };
}

export async function readStatementFile(file, encoding = "auto", sheetIndex = 0, language) {
  const t = translator(language);
  if (!file?.size || file.size > maxBytes) throw new Error(t("statement.chooseANonemptyFileUp"));
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.xlsx?$/i.test(file.name)) return excel(bytes, sheetIndex, t);
  if (!/\.(csv|tsv|txt)$/i.test(file.name)) throw new Error(t("statement.supportedFilesIncludeCsvTsv"));
  const decoded = decode(bytes, encoding, t);
  return { rows: readCSV(decoded.text,t), sheets: [], encoding: decoded.encoding };
}
