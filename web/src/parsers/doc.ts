// Extraction de texte des anciens .doc (Word 97-2003) via la table de pièces (CLX).
import type { FlowDoc } from "./types";
import { readCfb } from "./cfb";
import { h } from "./util";

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function decode(word: Uint8Array, offset: number, chars: number, compressed: boolean): string {
  if (offset < 0 || chars <= 0 || offset >= word.length) return "";
  if (compressed) return new TextDecoder("windows-1252").decode(word.subarray(offset, Math.min(word.length, offset + chars)));
  return new TextDecoder("utf-16le").decode(word.subarray(offset, Math.min(word.length, offset + chars * 2)));
}

function fromPieces(word: Uint8Array, table: Uint8Array): string {
  let cur = 0x20;
  const csw = u16(word, cur);
  cur += 2 + csw * 2;
  const cslw = u16(word, cur);
  const lw = cur + 2;
  const ccpText = cslw >= 4 ? u32(word, lw + 12) : 0;
  cur = lw + cslw * 4;
  const cb = u16(word, cur);
  const fcStart = cur + 2;
  if (cb < 34 * 8 || fcStart + 34 * 8 > word.length) return "";
  const fcClx = u32(word, fcStart + 33 * 8);
  const lcbClx = u32(word, fcStart + 33 * 8 + 4);
  if (!lcbClx || fcClx + lcbClx > table.length) return "";
  const clx = table.subarray(fcClx, fcClx + lcbClx);
  let pos = 0;
  while (pos + 3 <= clx.length && clx[pos] === 1) pos += 3 + u16(clx, pos + 1);
  if (pos + 5 > clx.length || clx[pos] !== 2) return "";
  pos++;
  const lcb = u32(clx, pos);
  pos += 4;
  if (lcb < 12 || (lcb - 4) % 12 !== 0 || pos + lcb > clx.length) return "";
  const plc = clx.subarray(pos, pos + lcb);
  const n = (lcb - 4) / 12;
  const cps: number[] = [];
  for (let i = 0; i <= n; i++) cps.push(u32(plc, i * 4));
  const pcd = (n + 1) * 4;
  const limit = ccpText > 0 ? ccpText : cps[n];
  let out = "";
  let used = 0;
  for (let i = 0; i < n && used < limit; i++) {
    const span = cps[i + 1] - cps[i];
    if (span <= 0) continue;
    if (cps[i] >= limit) break;
    const chars = Math.min(span, limit - used);
    let fc = u32(plc, pcd + i * 8 + 2);
    const compressed = (fc & 0x40000000) !== 0;
    if (compressed) fc = (fc & 0x3fffffff) / 2;
    out += decode(word, fc, chars, compressed);
    used += chars;
  }
  return out;
}

function fromRange(word: Uint8Array): string {
  if (word.length < 0x20) return "";
  const min = u32(word, 0x18);
  const max = u32(word, 0x1c);
  if (max <= min || min >= word.length) return "";
  const slice = word.subarray(min, Math.min(max, word.length));
  let zeros = 0;
  const n = Math.min(slice.length, 200);
  for (let i = 1; i < n; i += 2) if (slice[i] === 0) zeros++;
  return new TextDecoder(n > 8 && zeros > n / 6 ? "utf-16le" : "windows-1252").decode(slice);
}

function clean(s: string): string {
  return s
    .replace(/\u0013[^\u0014\u0015]*\u0014/g, "") // codes de champ
    .replace(/[\u0013\u0015]/g, "")
    .replace(/\u0007/g, "\t")
    .replace(/\u000b/g, "\n")
    .replace(/\u000c/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u0000-\u0006\u0008\u000e-\u001f]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseDoc(data: ArrayBuffer): FlowDoc {
  const cfb = readCfb(new Uint8Array(data));
  const word = cfb.find("WordDocument");
  if (!word || word.length < 0x30) throw new Error("Ce fichier .doc est illisible");
  if (u16(word, 0) !== 0xa5ec) throw new Error("Ce fichier n'est pas un document Word 97-2003");
  const flags = u16(word, 0x0a);
  if (flags & 0x0100) throw new Error("Ce document Word est chiffré");
  const one = (flags & 0x0200) !== 0;
  const table = cfb.find(one ? "1Table" : "0Table") ?? cfb.find(one ? "0Table" : "1Table");
  const text = clean((table ? fromPieces(word, table) : "") || fromRange(word));
  if (!text) throw new Error("Aucun texte trouvé dans ce document Word");
  const root = h("article", { class: "doc plain-doc" });
  for (const para of text.split(/\n/)) root.append(para.trim() ? h("p", null, para) : h("p", { class: "empty" }, h("br")));
  return {
    kind: "flow",
    root,
    note: "Ancien format .doc : le texte est extrait, la mise en forme d'origine (tableaux, images) n'est pas conservée. Enregistrez-le en .docx pour une lecture complète.",
  };
}
