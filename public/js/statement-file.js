const maxBytes = 8 * 1024 * 1024;
const maxRows = 5000;
const maxCols = 100;
const limitError = () => new Error("单表最多 5000 行、100 列，请拆分后重试");

function decode(bytes, encoding) {
  const codecs = encoding !== "auto" ? [encoding] :
    bytes[0] === 255 && bytes[1] === 254 ? ["utf-16le"] :
    bytes[0] === 254 && bytes[1] === 255 ? ["utf-16be"] : ["utf-8", "gb18030"];
  for (const codec of codecs) {
    try {
      const text = new TextDecoder(codec, { fatal: true }).decode(bytes);
      if (!text.includes("\0")) return { text, encoding: codec };
    } catch { /* Try the other local decoder. */ }
  }
  throw new Error("无法解码，请选择正确的 CSV 编码或另存为 UTF-8");
}

export function readCSV(text) {
  // Ignore short preambles and trailing tabs used to preserve order numbers.
  const sample = text.slice(0, 65536).split(/\r\n?|\n/).slice(0, 100);
  const score = sep => sample.reduce((max, line) => Math.max(max, line.trimEnd().split(sep).length), 0);
  const delimiter = [",", "\t", ";"].sort((a,b) => score(b) - score(a))[0];
  const rows = [];
  let cells = [], cell = "", quoted = false, closed = false, line = 1, start = 1;
  const push = () => {
    if (cells.length >= maxCols) throw limitError();
    cells.push(cell.trim());
    cell = "";
    closed = false;
  };
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === "\r" || c === "\n" || c === undefined) {
      if (c === "\r" && text[i+1] === "\n") i++;
      if (quoted) {
        if (c === undefined) throw new Error("第 " + start + " 行的引号没有闭合");
        cell += "\n";
      } else {
        push();
        if (cells.some(Boolean)) rows.push({ line: start, cells });
        if (rows.length > maxRows) throw limitError();
        cells = [];
        start = line + 1;
      }
      line++;
    } else if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i+1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === delimiter) push();
    else if (closed && !/\s/.test(c)) throw new Error("第 " + start + " 行引号后有多余内容");
    else if (c === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else cell += c;
  }
  return rows;
}

// Bound normal ZIP expansion before handing an XLSX workbook to the local reader.
function checkZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) !== 0x06054b50) continue;
    let offset = view.getUint32(i + 16, true), size = 0;
    const count = view.getUint16(i + 10, true);
    for (let n = 0; n < count; n++) {
      if (offset + 46 > i || view.getUint32(offset, true) !== 0x02014b50) throw new Error("Excel 文件目录损坏");
      size += view.getUint32(offset + 24, true);
      if (size > 48 * 1024 * 1024) throw new Error("Excel 解压后超过 48 MB，请拆分文件");
      offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return;
  }
  throw new Error("Excel 文件不完整，请重新导出");
}

async function excel(bytes, sheetIndex) {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) checkZip(bytes);
  else if (bytes[0] !== 0xd0 || bytes[1] !== 0xcf) throw new Error("请选择标准 XLS 或 XLSX 工作簿");
  const XLSX = await import("../vendor/sheetjs/xlsx.mjs");
  if (bytes[0] === 0xd0) XLSX.set_cptable(await import("../vendor/sheetjs/dist/cpexcel.full.mjs"));
  let book;
  try {
    book = XLSX.read(bytes, { type: "array", cellHTML: false, cellNF: true, cellFormula: true,
      sheetRows: maxRows + 1, sheets: sheetIndex, bookVBA: false, WTF: false });
  } catch { throw new Error("Excel 文件损坏或已加密，请另存为未加密的工作簿"); }
  const sheets = book.SheetNames, sheet = book.Sheets[sheets[sheetIndex]];
  if (!sheet) throw new Error("找不到工作表");
  const rows = [];
  if (sheet["!ref"]) {
    const { s, e } = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"]);
    if (e.r >= maxRows || e.c >= maxCols) throw limitError();
    for (let r = s.r; r <= e.r; r++) {
      const cells = [];
      let issue = "";
      for (let c = 0; c <= e.c; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })];
        if (cell?.f || cell?.t === "e") issue = "含公式或错误值，请先粘贴为值";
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

export async function readStatementFile(file, encoding = "auto", sheetIndex = 0) {
  if (!file?.size || file.size > maxBytes) throw new Error("请选择非空文件，大小不超过 8 MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.xlsx?$/i.test(file.name)) return excel(bytes, sheetIndex);
  if (!/\.(csv|tsv|txt)$/i.test(file.name)) throw new Error("支持 CSV、TSV、XLS 和 XLSX 文件");
  const decoded = decode(bytes, encoding);
  return { rows: readCSV(decoded.text), sheets: [], encoding: decoded.encoding };
}
