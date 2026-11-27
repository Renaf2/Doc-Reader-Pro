import type { Parsed } from "./types";
import { ParseError } from "./types";
import { setNumLocale } from "./numfmt";

export const FORMATS: Record<string, { mime: string; kind: "pdf" | "word" | "excel" | "ppt" | "text" }> = {
  pdf: { mime: "application/pdf", kind: "pdf" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "word" },
  doc: { mime: "application/msword", kind: "word" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "excel" },
  xlsm: { mime: "application/vnd.ms-excel.sheet.macroEnabled.12", kind: "excel" },
  xls: { mime: "application/vnd.ms-excel", kind: "excel" },
  csv: { mime: "text/csv", kind: "excel" },
  tsv: { mime: "text/tab-separated-values", kind: "excel" },
  pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "ppt" },
  txt: { mime: "text/plain", kind: "text" },
  md: { mime: "text/markdown", kind: "text" },
  markdown: { mime: "text/markdown", kind: "text" },
  log: { mime: "text/plain", kind: "text" },
  json: { mime: "application/json", kind: "text" },
};

export const extOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");
export const isSupported = (name: string) => extOf(name) in FORMATS;

export { setNumLocale };

export async function parseDocument(data: ArrayBuffer, ext: string): Promise<Parsed> {
  try {
    switch (ext) {
      case "pdf": {
        const head = new Uint8Array(data.slice(0, 1024));
        const sig = String.fromCharCode(...head);
        if (data.byteLength < 8 || !sig.includes("%PDF")) throw new ParseError("Ce fichier n'est pas un PDF valide");
        return { kind: "pdf", data };
      }
      case "docx": {
        const m = await import("./docx");
        return await m.parseDocx(data);
      }
      case "doc": {
        const m = await import("./doc");
        return m.parseDoc(data);
      }
      case "xlsx":
      case "xlsm": {
        const m = await import("./xlsx");
        return await m.parseXlsx(data);
      }
      case "xls": {
        const bytes = new Uint8Array(data);
        // certains .xls sont en réalité des .xlsx ou du CSV renommés
        if (bytes[0] === 0x50 && bytes[1] === 0x4b) return await (await import("./xlsx")).parseXlsx(data);
        if (bytes[0] !== 0xd0) return (await import("./text")).parseCsv(data);
        return await (await import("./xls")).parseXls(bytes);
      }
      case "csv":
        return (await import("./text")).parseCsv(data);
      case "tsv":
        return (await import("./text")).parseCsv(data, "\t");
      case "pptx": {
        const m = await import("./pptx");
        return await m.parsePptx(data);
      }
      case "md":
      case "markdown":
        return (await import("./text")).parseMarkdown(data);
      case "json":
        return (await import("./text")).parseTxt(data, "json");
      case "txt":
      case "log":
        return (await import("./text")).parseTxt(data);
      default:
        throw new ParseError("Format non pris en charge");
    }
  } catch (e) {
    if (e instanceof Error && /end of central directory|zip|corrupt/i.test(e.message))
      throw new ParseError("Fichier endommagé ou protégé par un mot de passe");
    throw e;
  }
}
