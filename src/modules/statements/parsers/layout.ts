/**
 * Rebuild a table from positioned text (a PDF text layer or OCR words).
 *
 * Text is grouped into lines by vertical position, words that sit close
 * together become one chunk, and the header line ("Date  Narration  ...
 * Balance") fixes where each column is. Every chunk below it goes to the
 * column it overlaps most. Amount columns are right aligned, so they are
 * matched on their right edge.
 */

import type { PositionedText } from './types.js';
import { classifyHeaderCell, gridToRows, linesToRows, mapHeader, type ColumnMap, type ColumnRole, type TableResult } from './table.js';
import { isAmount, type DateOrder } from './values.js';

export interface Chunk extends PositionedText {
  /** The pieces of text this chunk was merged from. */
  parts: PositionedText[];
}

export interface Line {
  page: number;
  y: number;
  h: number;
  chunks: Chunk[];
}

/** Group text into lines, and words within a line into chunks. */
export function groupLines(items: PositionedText[]): Line[] {
  const sorted = items
    .filter((t) => t.str.trim())
    .sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);

  const lines: Array<Omit<Line, 'chunks'> & { chunks: PositionedText[] }> = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    const tolerance = Math.max(2, Math.min(item.h, last?.h ?? item.h) * 0.5);
    if (last && last.page === item.page && Math.abs(last.y - item.y) <= tolerance) {
      last.chunks.push(item);
      last.h = Math.max(last.h, item.h);
    } else {
      lines.push({ page: item.page, y: item.y, h: item.h, chunks: [item] });
    }
  }

  return lines.map((line) => {
    line.chunks.sort((a, b) => a.x - b.x);
    const merged: Chunk[] = [];
    for (const c of line.chunks) {
      const prev = merged[merged.length - 1];
      // Gap smaller than about one character width: same phrase. Two amounts
      // side by side are always separate columns.
      const charWidth = Math.max(1, (c.x2 - c.x) / Math.max(1, c.str.length));
      const bothAmounts = prev && isAmount(prev.str) && isAmount(c.str);
      if (prev && !bothAmounts && c.x - prev.x2 < Math.max(charWidth * 1.2, line.h * 0.45)) {
        prev.str = `${prev.str}${c.x - prev.x2 > charWidth * 0.15 ? ' ' : ''}${c.str}`.replace(/\s+/g, ' ');
        prev.x2 = Math.max(prev.x2, c.x2);
        prev.parts.push(c);
      } else {
        merged.push({ ...c, str: c.str.trim(), parts: [c] });
      }
    }
    return { ...line, chunks: merged.filter((c) => c.str) };
  });
}

const joinParts = (parts: PositionedText[]): string => parts.map((p) => p.str.trim()).join(' ').replace(/\s+/g, ' ');

/**
 * Header words of two columns can sit so close that they merge into one chunk
 * ("Deposit Amt. Closing Balance"). Split at the widest gap where both sides
 * read as different column headers.
 */
function splitHeaderChunk(chunk: Chunk, h: number): Chunk[] {
  const parts = chunk.parts;
  let best = -1;
  let bestGap = 0;
  for (let k = 1; k < parts.length; k++) {
    const gap = parts[k].x - parts[k - 1].x2;
    // Equal gaps (words spread evenly by the PDF reader): keep the first split.
    if (gap < h * 0.25 || (best >= 0 && gap <= bestGap + 0.5)) continue;
    const left = classifyHeaderCell(joinParts(parts.slice(0, k)));
    const right = classifyHeaderCell(joinParts(parts.slice(k)));
    // "Withdrawal | Amt." is one header, not a debit and an amount column.
    const amountSuffix = right === 'amount' && (left === 'debit' || left === 'credit');
    if (left && right && left !== right && !amountSuffix) {
      best = k;
      bestGap = gap;
    }
  }
  if (best < 0) return [chunk];
  const make = (ps: PositionedText[]): Chunk => ({ ...ps[0], x2: ps[ps.length - 1].x2, str: joinParts(ps), parts: ps });
  return [...splitHeaderChunk(make(parts.slice(0, best)), h), ...splitHeaderChunk(make(parts.slice(best)), h)];
}

interface ColumnSpan {
  role: ColumnRole | null;
  x: number;
  x2: number;
}

const RIGHT_ALIGNED: ColumnRole[] = ['debit', 'credit', 'amount', 'balance'];

/** A header line, possibly with its second line ("Withdrawal" / "Amt."). */
function headerSpans(rawLine: Line, next?: Line): ColumnSpan[] | null {
  const line: Line = { ...rawLine, chunks: rawLine.chunks.flatMap((c) => splitHeaderChunk(c, rawLine.h)) };
  const cells = line.chunks.map((c) => c.str);
  let spans: ColumnSpan[] = line.chunks.map((c) => ({ role: classifyHeaderCell(c.str), x: c.x, x2: c.x2 }));
  if (!mapHeader(cells)) {
    // Header split over two lines: join words that sit above each other.
    if (!next || next.page !== line.page || next.y - line.y > line.h * 2.5) return null;
    const joined = line.chunks.map((c) => ({ ...c }));
    for (const n of next.chunks) {
      const above = joined.find((c) => n.x < c.x2 + 4 && n.x2 > c.x - 4);
      if (above) {
        above.str = `${above.str} ${n.str}`;
        above.x = Math.min(above.x, n.x);
        above.x2 = Math.max(above.x2, n.x2);
      } else {
        joined.push({ ...n });
      }
    }
    joined.sort((a, b) => a.x - b.x);
    if (!mapHeader(joined.map((c) => c.str))) return null;
    spans = joined.map((c) => ({ role: classifyHeaderCell(c.str), x: c.x, x2: c.x2 }));
  }
  return spans;
}

function assignColumn(chunk: PositionedText, spans: ColumnSpan[]): number {
  let best = -1;
  let bestScore = -Infinity;
  spans.forEach((s, idx) => {
    const overlap = Math.min(chunk.x2, s.x2) - Math.max(chunk.x, s.x);
    const right = s.role && RIGHT_ALIGNED.includes(s.role);
    // Distance between the edges the column is aligned on.
    const edge = right ? Math.abs(chunk.x2 - s.x2) : Math.abs(chunk.x - s.x);
    const score = (overlap > 0 ? overlap : 0) * 2 - edge;
    if (score > bestScore) {
      bestScore = score;
      best = idx;
    }
  });
  return best;
}

/**
 * Build cells for every line below a header, header by header (a header
 * repeated on each page re-fixes the columns for that page).
 */
export function layoutToRows(items: PositionedText[], dateOrder?: DateOrder): TableResult & { headerFound: boolean } {
  const lines = groupLines(items);
  const grid: string[][] = [];
  const gapOk: boolean[] = [];
  let spans: ColumnSpan[] | null = null;
  let map: ColumnMap | null = null;
  let prevLine: Line | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const found = headerSpans(line, lines[i + 1]);
    if (found) {
      const cells = found.map(() => '');
      const nextMap = mapHeader(found.map((s) => (s.role ? headerLabel(s.role) : '')));
      if (nextMap) {
        spans = found;
        map = nextMap;
        // Skip the second header line if the header used it.
        if (lines[i + 1] && !mapHeader(line.chunks.flatMap((c) => splitHeaderChunk(c, line.h)).map((c) => c.str))) i++;
        prevLine = null;
        grid.push(cells);
        gapOk.push(false);
        continue;
      }
    }
    if (!spans || !map) continue;
    // A new page without its own header keeps the last page's columns. Its first
    // line is never glued onto the row above (closeToPrev is per page).
    const cells: string[] = spans.map(() => '');
    for (const chunk of line.chunks) {
      const col = assignColumn(chunk, spans);
      if (col >= 0) cells[col] = cells[col] ? `${cells[col]} ${chunk.str}` : chunk.str;
    }
    const closeToPrev = prevLine !== null && prevLine.page === line.page && line.y - prevLine.y <= Math.max(line.h, prevLine.h) * 1.9;
    grid.push(cells);
    gapOk.push(closeToPrev);
    prevLine = line;
  }

  if (!map) {
    const text = lines.map((l) => l.chunks.map((c) => c.str).join(' '));
    return { ...linesToRows(text, dateOrder), headerFound: false };
  }
  const result = gridToRows(grid, map, 0, { dateOrder, allowContinuation: (idx) => gapOk[idx] === true });
  return { ...result, headerFound: true };
}

/** A canonical header word per role, so mapHeader can read spans back. */
function headerLabel(role: ColumnRole): string {
  switch (role) {
    case 'date': return 'Date';
    case 'valueDate': return 'Value Date';
    case 'description': return 'Description';
    case 'debit': return 'Debit';
    case 'credit': return 'Credit';
    case 'amount': return 'Amount';
    case 'drcr': return 'Dr/Cr';
    case 'balance': return 'Balance';
    case 'reference': return 'Reference';
  }
}
