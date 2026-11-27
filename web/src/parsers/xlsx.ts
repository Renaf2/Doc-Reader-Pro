import JSZip from "jszip";
import type { Sheet, SheetsDoc } from "./types";
import { colIndex, decodeEntities, parseRels, parseXml, resolvePath, descendants, yieldToUi, zipText } from "./util";
import { BUILTIN, formatCell, isDateFormat } from "./numfmt";

const MAX_ROWS = 200_000;
const MAX_COLS = 1_000;

function attrOf(tag: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? decodeEntities(m[1]) : null;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const out: string[] = [];
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const body = (m[1] ?? "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
    let s = "";
    const tr = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;
    let t: RegExpExecArray | null;
    while ((t = tr.exec(body))) s += t[1] ?? "";
    out.push(decodeEntities(s));
  }
  return out;
}

function parseStyles(xml: string | null): { fmts: (string | undefined)[] } {
  if (!xml) return { fmts: [] };
  const custom = new Map<number, string>();
  const nf = /<numFmt\b([^>]*)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nf.exec(xml))) {
    const id = attrOf(m[1], "numFmtId");
    const code = attrOf(m[1], "formatCode");
    if (id != null && code != null) custom.set(parseInt(id, 10), code);
  }
  const cellXfs = /<cellXfs\b[\s\S]*?<\/cellXfs>/.exec(xml)?.[0] ?? "";
  const fmts: (string | undefined)[] = [];
  const xf = /<xf\b([^>]*?)(?:\/>|>)/g;
  while ((m = xf.exec(cellXfs))) {
    const id = parseInt(attrOf(m[1], "numFmtId") ?? "0", 10);
    fmts.push(custom.get(id) ?? BUILTIN[id]);
  }
  return { fmts };
}

function parseSheetXml(xml: string, sst: string[], fmts: (string | undefined)[], date1904: boolean): Sheet {
  const rows: string[][] = [];
  const formulas = new Map<number, string>();
  const widths: number[] = [];
  let maxCol = 0;
  let truncated = false;
  const colsXml = /<cols>([\s\S]*?)<\/cols>/.exec(xml)?.[1];
  if (colsXml) {
    const cr = /<col\b([^>]*?)\/?>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cr.exec(colsXml))) {
      const min = parseInt(attrOf(cm[1], "min") ?? "0", 10) - 1;
      const max = Math.min(parseInt(attrOf(cm[1], "max") ?? "0", 10) - 1, MAX_COLS);
      const w = parseFloat(attrOf(cm[1], "width") ?? "0");
      const hidden = attrOf(cm[1], "hidden") === "1";
      for (let c = min; c <= max && c >= 0; c++) widths[c] = hidden ? 0 : w;
    }
  }
  const dataStart = xml.indexOf("<sheetData");
  const data = dataStart >= 0 ? xml.slice(dataStart) : "";
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm: RegExpExecArray | null;
  let autoRow = 0;
  while ((rm = rowRe.exec(data))) {
    const rAttr = attrOf(rm[1], "r");
    const r = rAttr ? parseInt(rAttr, 10) - 1 : autoRow;
    autoRow = r + 1;
    if (r >= MAX_ROWS) {
      truncated = true;
      break;
    }
    if (!rm[2]) continue;
    const row: string[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    let autoCol = 0;
    while ((cm = cellRe.exec(rm[2]))) {
      const ref = attrOf(cm[1], "r");
      const c = ref ? colIndex(ref) : autoCol;
      autoCol = c + 1;
      if (c >= MAX_COLS) continue;
      const inner = cm[2] ?? "";
      if (!inner) continue;
      const t = attrOf(cm[1], "t") ?? "n";
      const s = parseInt(attrOf(cm[1], "s") ?? "0", 10);
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let text = "";
      if (t === "s") text = v != null ? (sst[parseInt(v, 10)] ?? "") : "";
      else if (t === "inlineStr") {
        const tr = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;
        let tm: RegExpExecArray | null;
        while ((tm = tr.exec(inner))) text += decodeEntities(tm[1] ?? "");
      } else if (t === "str") text = decodeEntities(v ?? "");
      else if (t === "b") text = v === "1" ? "VRAI" : "FAUX";
      else if (t === "e") text = decodeEntities(v ?? "");
      else if (t === "d") text = v ?? "";
      else if (v != null && v !== "") {
        const n = Number(v);
        text = isNaN(n) ? v : formatCell(n, fmts[s], date1904);
      }
      const f = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(inner)?.[1];
      if (f) formulas.set(r * 16384 + c, "=" + decodeEntities(f));
      if (text === "" && !f) continue;
      row[c] = text;
      if (c + 1 > maxCol) maxCol = c + 1;
    }
    if (row.length) rows[r] = row;
  }
  for (let i = 0; i < rows.length; i++) rows[i] = rows[i] ?? [];
  return { name: "", rows, cols: maxCol, widths, formulas: formulas.size ? formulas : undefined, truncated };
}

export async function parseXlsx(data: ArrayBuffer): Promise<SheetsDoc> {
  const zip = await JSZip.loadAsync(data);
  const wbXml = await zipText(zip, "xl/workbook.xml");
  if (!wbXml) throw new Error("Classeur Excel invalide (workbook.xml introuvable)");
  const rels = parseRels(await zipText(zip, "xl/_rels/workbook.xml.rels"));
  const sst = parseSharedStrings(await zipText(zip, "xl/sharedStrings.xml"));
  const { fmts } = parseStyles(await zipText(zip, "xl/styles.xml"));
  const wbDoc = parseXml(wbXml);
  const date1904 = descendants(wbDoc, "workbookPr")[0]?.getAttribute("date1904") === "1";
  const sheets: Sheet[] = [];
  for (const s of descendants(wbDoc, "sheet")) {
    const name = s.getAttribute("name") ?? `Feuille ${sheets.length + 1}`;
    const rid = s.getAttribute("r:id") ?? "";
    const rel = rels.get(rid);
    if (!rel) continue;
    const xml = await zipText(zip, resolvePath("xl", rel.target));
    if (!xml) continue;
    const sh = parseSheetXml(xml, sst, fmts, date1904);
    sh.name = name;
    sh.hidden = s.getAttribute("state") === "hidden" || s.getAttribute("state") === "veryHidden";
    sheets.push(sh);
    await yieldToUi();
  }
  if (!sheets.length) throw new Error("Ce classeur ne contient aucune feuille");
  const note = sheets.some((s) => s.truncated) ? `Feuille tronquée à ${MAX_ROWS.toLocaleString("fr-FR")} lignes.` : undefined;
  return { kind: "sheets", sheets, note };
}

export { isDateFormat };
