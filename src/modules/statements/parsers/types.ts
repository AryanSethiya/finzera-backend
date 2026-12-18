import type { DateOrder } from './values.js';

/** One transaction line read from a statement, before classification. */
export interface StatementRow {
  /** Position in the statement, from 0. */
  index: number;
  date: string; // YYYY-MM-DD
  description: string;
  amount: string; // absolute, 2 decimals
  type: 'income' | 'expense';
  balance?: string;
  reference?: string;
  /** False when the running balance did not add up around this row. */
  balanceOk?: boolean;
}

export type ExtractionMethod = 'pdf-text' | 'pdf-ocr' | 'image-ocr' | 'spreadsheet' | 'csv';

export interface ExtractionResult {
  rows: StatementRow[];
  method: ExtractionMethod;
  /** Problems worth showing the user (e.g. balances that did not add up). */
  warnings: string[];
  pages?: number;
}

/** A piece of text with its position on the page (PDF text layer or OCR word). */
export interface PositionedText {
  page: number;
  /** Left edge and right edge. */
  x: number;
  x2: number;
  /** Top of the text, growing downwards. */
  y: number;
  /** Text height. */
  h: number;
  str: string;
}

export interface ExtractOptions {
  password?: string;
  dateOrder?: DateOrder;
}
