export type Sheet = {
  name: string;
  rows: string[][];
  cols: number;
  /** largeur indicative des colonnes en caractères */
  widths?: number[];
  /** formules : clé = ligne * 16384 + colonne */
  formulas?: Map<number, string>;
  hidden?: boolean;
  truncated?: boolean;
};

export type FlowDoc = {
  kind: "flow";
  root: HTMLElement;
  note?: string;
  mono?: boolean;
  dispose?: () => void;
};

export type SheetsDoc = { kind: "sheets"; sheets: Sheet[]; note?: string };
export type PdfDoc = { kind: "pdf"; data: ArrayBuffer };
export type Parsed = PdfDoc | FlowDoc | SheetsDoc;

export class ParseError extends Error {}
