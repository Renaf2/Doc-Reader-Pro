import type { Bookmark, DocMeta } from "../store";

export type TocItem = { title: string; level: number; go: () => void | Promise<void> };
export type MarkInfo = { pos: number; page?: number; sheet?: number; row?: number; label: string };

export type ViewContext = {
  meta: DocMeta;
  /** notifie un changement de position / d'étiquette */
  changed: () => void;
  /** tap simple : afficher/masquer les contrôles */
  tap: () => void;
  link: (url: string) => void;
  toast: (m: string) => void;
};

export interface ReaderView {
  el: HTMLElement;
  /** progression 0..1 */
  getPos(): number;
  seekFrac(f: number): void;
  /** libellé de position (« Page 3 / 120 », « 45 % »…) */
  label(): string;
  /** pas de curseur (1 / (nbPages-1) pour un PDF) */
  step(): number;
  mark(): MarkInfo;
  goMark(b: Bookmark): void;
  isMarked(list: Bookmark[]): Bookmark | undefined;
  toc(): Promise<TocItem[]>;
  search(q: string): Promise<number>;
  searchStep(dir: 1 | -1): number;
  searchClear(): void;
  appearance(): HTMLElement | null;
  state(): Partial<DocMeta>;
  applySettings(): void;
  destroy(): void;
}
