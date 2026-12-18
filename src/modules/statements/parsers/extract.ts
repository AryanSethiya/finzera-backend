/**
 * Entry point: work out what kind of file was uploaded and read its
 * transactions. The file only ever lives in memory: nothing is written to disk.
 */

import { layoutToRows } from './layout.js';
import { ocrImage } from './ocr.js';
import { openPdf, readPdfText, renderPdfPages, UnreadableFileError } from './pdf.js';
import { readSpreadsheet } from './spreadsheet.js';
import type { ExtractOptions, ExtractionResult, PositionedText } from './types.js';

export type StatementFileKind = 'pdf' | 'xlsx' | 'xls' | 'csv' | 'image';

const MAX_OCR_PAGES = 15;
/** Below this many characters per page a PDF is treated as a scan. */
const SCAN_CHARS_PER_PAGE = 80;

/** Detect the file type from its first bytes, with the file name as a hint for text formats. */
export function detectFileKind(data: Buffer, fileName = ''): StatementFileKind | null {
  const head = data.subarray(0, 8);
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  // A PDF can have junk before its header; look a little further in.
  if (data.subarray(0, 1024).toString('latin1').includes('%PDF-')) return 'pdf';
  if (head[0] === 0x50 && head[1] === 0x4b) return 'xlsx'; // zip container
  if (head.readUInt32BE(0) === 0xd0cf11e0) return 'xls'; // OLE2 compound file
  if (head[0] === 0x89 && head.subarray(1, 4).toString('latin1') === 'PNG') return 'image';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image'; // JPEG
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  const text = data.subarray(0, 4096).toString('utf8');
  // eslint-disable-next-line no-control-regex
  const looksText = !/[\x00-\x08\x0e-\x1f]/.test(text);
  if (looksText && (ext === 'csv' || ext === 'txt' || /[,;\t]/.test(text))) return 'csv';
  if (looksText && /<table|<html/i.test(text) && (ext === 'xls' || ext === 'html')) return 'xls'; // HTML "xls" exports
  return null;
}

export async function extractStatement(data: Buffer, kind: StatementFileKind, options: ExtractOptions = {}): Promise<ExtractionResult> {
  switch (kind) {
    case 'csv': {
      const r = readSpreadsheet(data, { dateOrder: options.dateOrder, isCsv: true });
      return { rows: r.rows, warnings: r.warnings, method: 'csv' };
    }
    case 'xlsx':
    case 'xls': {
      const r = readSpreadsheet(data, { dateOrder: options.dateOrder });
      return { rows: r.rows, warnings: r.warnings, method: 'spreadsheet' };
    }
    case 'image': {
      const words = await ocrImage(data, 1);
      const r = layoutToRows(words, options.dateOrder);
      return { rows: r.rows, warnings: [...r.warnings, ...ocrWarning()], method: 'image-ocr', pages: 1 };
    }
    case 'pdf': {
      const doc = await openPdf(data, options.password);
      try {
        const text = await readPdfText(doc);
        if (text.charsPerPage >= SCAN_CHARS_PER_PAGE) {
          const r = layoutToRows(text.items, options.dateOrder);
          if (r.rows.length > 0) {
            return { rows: r.rows, warnings: r.warnings, method: 'pdf-text', pages: text.pages };
          }
        }
        // Scanned (or text layer we cannot use): OCR the rendered pages.
        const images = await renderPdfPages(doc, MAX_OCR_PAGES);
        const words: PositionedText[] = [];
        for (let i = 0; i < images.length; i++) {
          words.push(...(await ocrImage(images[i], i + 1)));
        }
        const r = layoutToRows(words, options.dateOrder);
        const warnings = [...r.warnings, ...ocrWarning()];
        if (doc.numPages > MAX_OCR_PAGES) warnings.push(`Only the first ${MAX_OCR_PAGES} pages were read.`);
        return { rows: r.rows, warnings, method: 'pdf-ocr', pages: images.length };
      } finally {
        await doc.destroy();
      }
    }
    default:
      throw new UnreadableFileError('Unsupported file type');
  }
}

function ocrWarning(): string[] {
  return ['This statement was read from an image (OCR). Check amounts and dates before importing.'];
}
