// Lecteur BIFF8 (.xls Excel 97-2003) : valeurs mises en cache uniquement.
import type { Sheet, SheetsDoc } from "./types";
import { readCfb } from "./cfb";
import { BUILTIN, formatCell, isDateFormat } from "./numfmt";
import { yieldToUi } from "./util";

type Rec = { id: number; start: number; len: number };

function records(b: Uint8Array, from = 0): Rec[] {
  const out: Rec[] = [];
  let p = from;
  while (p + 4 <= b.length) {
    const id = b[p] | (b[p + 1] << 8);
    const len = b[p + 2] | (b[p + 3] << 8);
    out.push({ id, start: p + 4, len });
    p += 4 + len;
  }
  return out;
}

class Seg {
  segs: Uint8Array[] = [];
  i = 0;
  p = 0;
  constructor(parts: Uint8Array[]) {
    this.segs = parts;
  }
  get done() {
    return this.i >= this.segs.length;
  }
  private norm() {
    while (this.i < this.segs.length && this.p >= this.segs[this.i].length) {
      this.i++;
      this.p = 0;
    }
  }
  u8(): number {
    this.norm();
    if (this.done) return 0;
    return this.segs[this.i][this.p++];
  }
  u16(): number {
    return this.u8() | (this.u8() << 8);
  }
  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number) {
    while (n > 0 && !this.done) {
      this.norm();
      if (this.done) return;
      const take = Math.min(n, this.segs[this.i].length - this.p);
      this.p += take;
      n -= take;
    }
  }
  /** lit une chaîne dont les caractères peuvent traverser un CONTINUE (nouvel octet d'option au début du segment) */
  chars(count: number, high: boolean): string {
    let s = "";
    let remaining = count;
    while (remaining > 0 && !this.done) {
      this.norm();
      if (this.done) break;
      const seg = this.segs[this.i];
      const atStart = this.p === 0 && this.i > 0 && s.length > 0;
      if (atStart) high = (this.u8() & 1) === 1;
      const bytesPer = high ? 2 : 1;
      const avail = Math.floor((seg.length - this.p) / bytesPer);
      const take = Math.min(avail, remaining);
      for (let k = 0; k < take; k++) {
        if (high) s += String.fromCharCode(seg[this.p] | (seg[this.p + 1] << 8));
        else s += String.fromCharCode(seg[this.p]);
        this.p += bytesPer;
      }
      remaining -= take;
      if (take === 0) this.p = seg.length;
    }
    return s;
  }
}

const CP1252 = new TextDecoder("windows-1252");
function latin(s: string): string {
  // les caractères « compressés » sont en cp1252 ; on remappe 0x80-0x9f
  let needs = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x80 && c <= 0x9f) {
      needs = true;
      break;
    }
  }
  if (!needs) return s;
  return CP1252.decode(Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff));
}

function readUnicodeString(b: Uint8Array, p: number, lenBytes: 1 | 2): { s: string; next: number } {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const cch = lenBytes === 1 ? b[p] : dv.getUint16(p, true);
  p += lenBytes;
  const flags = b[p++];
  const high = (flags & 1) === 1;
  if (flags & 8) p += 2;
  if (flags & 4) p += 4;
  let s = "";
  for (let i = 0; i < cch; i++) {
    if (high) {
      s += String.fromCharCode(dv.getUint16(p, true));
      p += 2;
    } else s += String.fromCharCode(b[p++]);
  }
  return { s: high ? s : latin(s), next: p };
}

function rk(v: number): number {
  let n: number;
  if (v & 2) n = v >> 2;
  else {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(4, (v & 0xfffffffc) >>> 0, true);
    n = buf.getFloat64(0, true);
  }
  return v & 1 ? n / 100 : n;
}

const ERRORS: Record<number, string> = { 0: "#NULL!", 7: "#DIV/0!", 15: "#VALUE!", 23: "#REF!", 29: "#NAME?", 36: "#NUM!", 42: "#N/A" };

export async function parseXls(bytes: Uint8Array): Promise<SheetsDoc> {
  const cfb = readCfb(bytes);
  const wb = cfb.find("Workbook") ?? cfb.find("Book");
  if (!wb) throw new Error("Classeur Excel ancien illisible (flux Workbook introuvable)");
  const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);
  const recs = records(wb);
  const sstParts: Uint8Array[] = [];
  const sst: string[] = [];
  const customFmt = new Map<number, string>();
  const xfFmt: number[] = [];
  const sheetInfos: { name: string; pos: number; hidden: boolean }[] = [];
  let date1904 = false;
  for (let k = 0; k < recs.length; k++) {
    const r = recs[k];
    if (r.id === 0x0a && k > 0 && sheetInfos.length) break;
    if (r.id === 0x22) date1904 = dv.getUint16(r.start, true) === 1;
    else if (r.id === 0x85) {
      const pos = dv.getUint32(r.start, true);
      const state = wb[r.start + 4];
      const type = wb[r.start + 5];
      if (type !== 0) continue;
      const { s } = readUnicodeString(wb, r.start + 6, 1);
      sheetInfos.push({ name: s, pos, hidden: state !== 0 });
    } else if (r.id === 0x41e) {
      const idx = dv.getUint16(r.start, true);
      customFmt.set(idx, readUnicodeString(wb, r.start + 2, 2).s);
    } else if (r.id === 0xe0) xfFmt.push(dv.getUint16(r.start + 2, true));
    else if (r.id === 0xfc) {
      sstParts.push(wb.subarray(r.start, r.start + r.len));
      let j = k + 1;
      while (j < recs.length && recs[j].id === 0x3c) {
        sstParts.push(wb.subarray(recs[j].start, recs[j].start + recs[j].len));
        j++;
      }
      const sg = new Seg(sstParts);
      sg.u32();
      const unique = sg.u32();
      for (let n = 0; n < unique && !sg.done; n++) {
        const cch = sg.u16();
        const flags = sg.u8();
        const rich = flags & 8 ? sg.u16() : 0;
        const ext = flags & 4 ? sg.u32() : 0;
        let s = sg.chars(cch, (flags & 1) === 1);
        if (!(flags & 1)) s = latin(s);
        sg.skip(rich * 4 + ext);
        sst.push(s);
      }
      k = j - 1;
    }
  }
  const fmtOf = (xf: number): string | undefined => {
    const id = xfFmt[xf];
    if (id == null) return undefined;
    return customFmt.get(id) ?? BUILTIN[id];
  };
  const sheets: Sheet[] = [];
  for (const info of sheetInfos) {
    const rows: string[][] = [];
    let maxCol = 0;
    const sr = records(wb, info.pos);
    let depth = 0;
    let pendingFormula: { r: number; c: number } | null = null;
    const put = (r: number, c: number, text: string) => {
      if (r >= 65536 || c >= 256) return;
      (rows[r] ??= [])[c] = text;
      if (c + 1 > maxCol) maxCol = c + 1;
    };
    for (const r of sr) {
      if (r.id === 0x809) {
        depth++;
        continue;
      }
      if (r.id === 0x0a) {
        depth--;
        if (depth <= 0) break;
        continue;
      }
      if (depth !== 1) continue;
      const s = r.start;
      switch (r.id) {
        case 0xfd: {
          const row = dv.getUint16(s, true);
          const col = dv.getUint16(s + 2, true);
          put(row, col, sst[dv.getUint32(s + 6, true)] ?? "");
          break;
        }
        case 0x203: {
          const row = dv.getUint16(s, true);
          const col = dv.getUint16(s + 2, true);
          put(row, col, formatCell(dv.getFloat64(s + 6, true), fmtOf(dv.getUint16(s + 4, true)), date1904));
          break;
        }
        case 0x27e: {
          const row = dv.getUint16(s, true);
          const col = dv.getUint16(s + 2, true);
          put(row, col, formatCell(rk(dv.getUint32(s + 6, true)), fmtOf(dv.getUint16(s + 4, true)), date1904));
          break;
        }
        case 0xbd: {
          const row = dv.getUint16(s, true);
          const first = dv.getUint16(s + 2, true);
          const n = (r.len - 6) / 6;
          for (let i = 0; i < n; i++) {
            const o = s + 4 + i * 6;
            put(row, first + i, formatCell(rk(dv.getUint32(o + 2, true)), fmtOf(dv.getUint16(o, true)), date1904));
          }
          break;
        }
        case 0x204: {
          const row = dv.getUint16(s, true);
          const col = dv.getUint16(s + 2, true);
          put(row, col, readUnicodeString(wb, s + 6, 2).s);
          break;
        }
        case 0x205: {
          const row = dv.getUint16(s, true);
          const col = dv.getUint16(s + 2, true);
          const v = wb[s + 6];
          put(row, col, wb[s + 7] ? (ERRORS[v] ?? "#ERR") : v ? "VRAI" : "FAUX");
          break;
        }
        case 0x06: {
          const row = dv.getUint16(s, true);
          const col = dv.getUint16(s + 2, true);
          const xf = dv.getUint16(s + 4, true);
          if (dv.getUint16(s + 12, true) === 0xffff) {
            const t = wb[s + 6];
            if (t === 0) pendingFormula = { r: row, c: col };
            else if (t === 1) put(row, col, wb[s + 8] ? "VRAI" : "FAUX");
            else if (t === 2) put(row, col, ERRORS[wb[s + 8]] ?? "#ERR");
          } else put(row, col, formatCell(dv.getFloat64(s + 6, true), fmtOf(xf), date1904));
          break;
        }
        case 0x207:
          if (pendingFormula) {
            put(pendingFormula.r, pendingFormula.c, readUnicodeString(wb, s, 2).s);
            pendingFormula = null;
          }
          break;
        default:
          break;
      }
    }
    for (let i = 0; i < rows.length; i++) rows[i] = rows[i] ?? [];
    sheets.push({ name: info.name, rows, cols: maxCol, hidden: info.hidden });
    await yieldToUi();
  }
  if (!sheets.length) throw new Error("Ce classeur ne contient aucune feuille");
  return { kind: "sheets", sheets, note: "Ancien format .xls : valeurs affichées, formules non détaillées." };
}
export { isDateFormat };
