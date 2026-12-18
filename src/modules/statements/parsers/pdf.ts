/**
 * PDF statements: read the text layer with positions (pdf.js). A PDF with
 * (almost) no text is a scan, and goes to OCR. Password-protected PDFs are
 * opened with the password the user gives; without one, or with a wrong one,
 * a typed error tells the client to ask for it.
 */

import { createRequire } from 'module';
import path from 'path';
import type { PositionedText } from './types.js';

export class PdfPasswordError extends Error {
  constructor(public readonly reason: 'required' | 'incorrect') {
    super(reason === 'required' ? 'This PDF is password protected' : 'The PDF password is incorrect');
    this.name = 'PdfPasswordError';
  }
}

export class UnreadableFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnreadableFileError';
  }
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type PdfDocument = Awaited<ReturnType<PdfJs['getDocument']>['promise']>;

let pdfjsPromise: Promise<PdfJs> | null = null;
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

const require = createRequire(import.meta.url);
function pdfjsAssetDir(sub: string): string {
  const pkg = path.dirname(require.resolve('pdfjs-dist/package.json'));
  return `${path.join(pkg, sub)}${path.sep}`;
}

export async function openPdf(data: Uint8Array, password?: string): Promise<PdfDocument> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(data), // pdf.js takes ownership of the buffer it is given
    password: password || undefined,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    standardFontDataUrl: pdfjsAssetDir('standard_fonts'),
    cMapUrl: pdfjsAssetDir('cmaps'),
    cMapPacked: true,
    verbosity: 0,
  });
  try {
    return await task.promise;
  } catch (err) {
    const e = err as { name?: string; code?: number; message?: string };
    if (e?.name === 'PasswordException') {
      // code 1 = NEED_PASSWORD, 2 = INCORRECT_PASSWORD
      throw new PdfPasswordError(e.code === 2 || password ? 'incorrect' : 'required');
    }
    throw new UnreadableFileError(`Could not read this PDF (${e?.message ?? 'unknown error'})`);
  }
}

export interface PdfText {
  items: PositionedText[];
  pages: number;
  /** Characters of real text per page; a scan has close to none. */
  charsPerPage: number;
}

export async function readPdfText(doc: PdfDocument, maxPages = 60): Promise<PdfText> {
  const items: PositionedText[] = [];
  let chars = 0;
  const pages = Math.min(doc.numPages, maxPages);
  for (let p = 1; p <= pages; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    for (const raw of content.items) {
      if (!('str' in raw)) continue;
      const str = raw.str;
      if (!str || !str.trim()) continue;
      const [a, b, , d, e, f] = raw.transform as number[];
      const h = Math.abs(d) || Math.hypot(a, b) || raw.height || 8;
      const x = e;
      const width = raw.width || str.length * h * 0.5;
      // PDF y grows upwards from the baseline; flip it so it grows downwards.
      const y = viewport.height - f - h;
      // pdf.js joins nearby runs into one item ("Deposit Amt. Closing Balance"),
      // so split items into words and spread them over the item's width.
      const perChar = width / Math.max(1, str.length);
      const re = /\S+/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(str)) !== null) {
        const wx = x + m.index * perChar;
        items.push({ page: p, x: wx, x2: wx + m[0].length * perChar, y, h, str: m[0] });
      }
      chars += str.replace(/\s/g, '').length;
    }
    page.cleanup();
  }
  return { items, pages, charsPerPage: pages ? chars / pages : 0 };
}

/** Render pages to PNG for OCR. Uses @napi-rs/canvas, which pdf.js picks up in Node. */
export async function renderPdfPages(doc: PdfDocument, maxPages: number, scale = 2.5): Promise<Buffer[]> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const images: Buffer[] = [];
  for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await page.render({ canvas: canvas as any, canvasContext: ctx as any, viewport }).promise;
    images.push(canvas.toBuffer('image/png'));
    page.cleanup();
  }
  return images;
}
