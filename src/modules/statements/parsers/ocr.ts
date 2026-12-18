/**
 * OCR for scanned statements and photos, with tesseract.js (WebAssembly, no
 * system install). Returns words with their boxes so the same layout reader
 * as for text PDFs can rebuild the table.
 *
 * The English model is downloaded once and cached in OCR_CACHE_DIR
 * (default: .cache/tesseract under the working directory). Set OCR_LANG_PATH
 * to a local folder holding eng.traineddata(.gz) to run fully offline.
 */

import path from 'path';
import fs from 'fs';
import type { PositionedText } from './types.js';
import { logger } from '../../../utils/logger.js';

type TesseractModule = typeof import('tesseract.js');
type Worker = Awaited<ReturnType<TesseractModule['createWorker']>>;

let workerPromise: Promise<Worker> | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      const cachePath = process.env.OCR_CACHE_DIR || path.join(process.cwd(), '.cache', 'tesseract');
      fs.mkdirSync(cachePath, { recursive: true });
      const worker = await createWorker('eng', 1, {
        cachePath,
        ...(process.env.OCR_LANG_PATH ? { langPath: process.env.OCR_LANG_PATH } : {}),
        logger: () => undefined,
        errorHandler: (e: unknown) => logger.warn({ err: e }, 'tesseract worker error'),
      });
      // Statements are tables of words: treat the page as sparse text blocks.
      await worker.setParameters({ preserve_interword_spaces: '1' });
      return worker;
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

/** OCR one image. Calls are queued: one worker, one page at a time. */
export function ocrImage(image: Buffer, page: number): Promise<PositionedText[]> {
  const run = async (): Promise<PositionedText[]> => {
    const worker = await getWorker();
    const { data } = await worker.recognize(image, {}, { blocks: true });
    const words: PositionedText[] = [];
    for (const block of data.blocks ?? []) {
      for (const para of block.paragraphs) {
        for (const line of para.lines) {
          for (const w of line.words) {
            if (!w.text.trim() || w.confidence < 20) continue;
            words.push({
              page,
              x: w.bbox.x0,
              x2: w.bbox.x1,
              y: w.bbox.y0,
              h: Math.max(1, w.bbox.y1 - w.bbox.y0),
              str: w.text,
            });
          }
        }
      }
    }
    return words;
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

export async function terminateOcr(): Promise<void> {
  if (!workerPromise) return;
  const w = await workerPromise.catch(() => null);
  workerPromise = null;
  await w?.terminate();
}
