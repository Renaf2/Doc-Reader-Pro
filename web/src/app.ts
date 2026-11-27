import { addFile, type DocMeta } from "./store";
import { FORMATS, extOf, isSupported } from "./parsers";
import { t } from "./i18n";
import { toast } from "./ui/sheet";

export const MAX_MB = 250;

export const ACCEPT = Object.keys(FORMATS)
  .map((e) => `.${e}`)
  .join(",");

export async function ingestFiles(files: File[]): Promise<DocMeta[]> {
  const supported = files.filter((f) => isSupported(f.name));
  const skipped = files.length - supported.length;
  if (!supported.length) {
    if (files.length) toast(t("nothingSupported"));
    return [];
  }
  const out: DocMeta[] = [];
  for (const f of supported) {
    if (f.size > MAX_MB * 1048576) {
      toast(t("tooBig", { name: f.name, max: MAX_MB }));
      continue;
    }
    const { meta, ephemeral } = await addFile(f, f.name, extOf(f.name), f.lastModified || Date.now());
    if (ephemeral) toast(t("storageFull"));
    out.push(meta);
  }
  if (skipped > 0) toast(t("skipped", { n: skipped }));
  return out;
}

export type Nav = {
  go(hash: string): void;
  back(fallback?: string): void;
  replace(hash: string): void;
};

export type AppApi = {
  nav: Nav;
  pickFiles(): void;
  pickFolder(): void;
  /** importe puis ouvre (un seul fichier) ou reste dans la bibliothèque */
  openFiles(files: File[]): Promise<void>;
  refreshLibrary?: () => void;
};
