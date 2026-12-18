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
import {
  classifyHeaderCell,
  FOOTER_TEXT,
  gridToRows,
  joinDescription,
  linesToRows,
  mapHeader,
  SKIP_DESCRIPTION,
  type ColumnMap,
  type ColumnRole,
  type TableResult,
} from './table.js';
import { detectDateOrder, isAmount, parseStatementDate, type DateOrder } from './values.js';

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

/**
 * A header line, possibly spread over up to three lines ("Value" / "Date",
 * "Withdrawal Amount" / "(INR )", with a one-line "Transaction Remarks"
 * centred between them). Returns the column spans and how many lines it used.
 */
function headerSpans(lines: Line[], i: number): { spans: ColumnSpan[]; used: number } | null {
  const first = lines[i];
  let joined: Chunk[] = first.chunks.flatMap((c) => splitHeaderChunk(c, first.h)).map((c) => ({ ...c }));
  for (let used = 1; used <= 3; used++) {
    if (used > 1) {
      const next = lines[i + used - 1];
      if (!next || next.page !== first.page || next.y - first.y > first.h * 2.5 * (used - 1)) return null;
      // Join words that sit above each other; anything else is a column of its own.
      const merged = joined.map((c) => ({ ...c }));
      for (const n of next.chunks) {
        const above = merged.find((c) => n.x < c.x2 + 4 && n.x2 > c.x - 4);
        if (above) {
          above.str = `${above.str} ${n.str}`;
          above.x = Math.min(above.x, n.x);
          above.x2 = Math.max(above.x2, n.x2);
        } else {
          merged.push({ ...n });
        }
      }
      joined = merged.sort((a, b) => a.x - b.x);
    }
    if (mapHeader(joined.map((c) => c.str))) {
      return { spans: joined.map((c) => ({ role: classifyHeaderCell(c.str), x: c.x, x2: c.x2 })), used };
    }
  }
  return null;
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

interface BodyLine {
  line: Line;
  cells: string[];
  /** Only narration or reference text: a wrapped line of some row. */
  textOnly: boolean;
}

/**
 * Build cells for every line below a header, header by header (a header
 * repeated on each page re-fixes the columns for that page). Then give every
 * wrapped narration line to the dated line it belongs to, and hand one grid
 * row per transaction to gridToRows.
 */
export function layoutToRows(items: PositionedText[], dateOrder?: DateOrder): TableResult & { headerFound: boolean } {
  const lines = groupLines(items);
  // Each section is the body below one header.
  const sections: Array<{ map: ColumnMap; body: BodyLine[] }> = [];
  let spans: ColumnSpan[] | null = null;
  let current: (typeof sections)[number] | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const found = headerSpans(lines, i);
    if (found) {
      const nextMap = mapHeader(found.spans.map((s) => (s.role ? headerLabel(s.role) : '')));
      if (nextMap) {
        spans = found.spans;
        current = { map: nextMap, body: [] };
        sections.push(current);
        i += found.used - 1;
        continue;
      }
    }
    if (!spans || !current) continue;
    const cells: string[] = spans.map(() => '');
    for (const chunk of line.chunks) {
      const col = assignColumn(chunk, spans);
      if (col >= 0) cells[col] = cells[col] ? `${cells[col]} ${chunk.str}` : chunk.str;
    }
    const { map } = current;
    // A time under the date ("10:55 AM") does not make a line a transaction.
    const isTime = (c: string, idx: number): boolean => idx === map.date && /^\d{1,2}:\d{2}(:\d{2})?\s*([ap]\.?m\.?)?$/i.test(c);
    const textOnly =
      cells.every((c, idx) => !c || idx === map.description || idx === map.reference || isTime(c, idx)) && !!cells[map.description ?? -1];
    current.body.push({ line, cells, textOnly });
  }

  if (sections.length === 0) {
    const text = lines.map((l) => l.chunks.map((c) => c.str).join(' '));
    return { ...linesToRows(text, dateOrder), headerFound: false };
  }

  const map = sections[0].map;
  const allDates = sections.flatMap((s) => s.body.map((b) => b.cells[s.map.date ?? -1] ?? '')).filter(Boolean);
  const order = dateOrder ?? detectDateOrder(allDates, 'dmy');

  const pitch = linePitch(sections.flatMap((s) => s.body.map((b) => b.line)));

  // gridToRows reads every section with the first section's columns, so
  // re-lay each row onto that map.
  const grid: string[][] = [];
  const width = Math.max(...Object.values(map).map((v) => (v ?? 0) + 1));
  for (const section of sections) {
    for (const row of assembleRows(section.body, section.map, order, pitch)) {
      const out = Array.from({ length: width }, () => '');
      for (const [role, idx] of Object.entries(section.map) as Array<[ColumnRole, number]>) {
        const target = map[role];
        if (target !== undefined && row[idx]) out[target] = row[idx];
      }
      grid.push(out);
    }
  }
  const result = gridToRows(grid, map, 0, { dateOrder: order, allowContinuation: () => false });
  return { ...result, headerFound: true };
}

/**
 * The normal distance between two lines of one table row. Gaps of about half a
 * line (a date centred between two narration lines) are not line spacing, so
 * only gaps of at least 0.9 line heights count, and the lower quartile keeps
 * the padding between rows out of it.
 */
function linePitch(lines: Line[]): number {
  const gaps: number[] = [];
  for (let k = 1; k < lines.length; k++) {
    const a = lines[k - 1];
    const b = lines[k];
    const h = Math.max(a.h, b.h);
    if (a.page === b.page && b.y - a.y >= h * 0.9) gaps.push(b.y - a.y);
  }
  if (gaps.length === 0) return 0;
  gaps.sort((x, y) => x - y);
  return gaps[Math.floor(gaps.length * 0.25)];
}

/**
 * Give each wrapped narration line to its transaction.
 *
 * Lines are split into blocks wherever the vertical gap is clearly wider than
 * the normal line spacing (the padding between table rows). A block with one
 * dated line is one transaction, whether its narration starts above the date
 * (cells centred vertically, as ICICI prints them) or below it. A block with
 * several dated lines has no row padding: wrapped lines go to the nearest
 * dated line when the block starts with narration (centred cells), otherwise
 * to the dated line above them.
 */
function assembleRows(body: BodyLine[], map: ColumnMap, order: DateOrder, pitch: number): string[][] {
  // mapHeader only accepts a header with a date and a description column.
  const dateCol = map.date ?? 0;
  const descCol = map.description ?? 0;
  const refCol = map.reference;
  const dated = body.map((b) => parseStatementDate(b.cells[dateCol] ?? '', order) !== null);
  const usable = (b: BodyLine): boolean => b.textOnly && !FOOTER_TEXT.test(b.cells[descCol]) && !SKIP_DESCRIPTION.test(b.cells[descCol]);

  // Blocks: consecutive lines on one page with no wide gap between them.
  const blocks: number[][] = [];
  for (let k = 0; k < body.length; k++) {
    const prev = body[k - 1]?.line;
    const cur = body[k].line;
    const h = Math.max(cur.h, prev?.h ?? cur.h);
    const gap = prev && prev.page === cur.page ? cur.y - prev.y : Infinity;
    const sameBlock = gap <= Math.max(pitch * 1.35, h * 1.05) && gap <= h * 2.5;
    if (sameBlock) blocks[blocks.length - 1].push(k);
    else blocks.push([k]);
  }

  // owner[k] = index of the dated line that line k belongs to.
  const owner: Array<number | null> = body.map((_, k) => (dated[k] ? k : null));
  let lastAnchor: number | null = null;
  for (const block of blocks) {
    const anchors = block.filter((k) => dated[k]);
    if (anchors.length === 0) {
      // Narration that wrapped past the row padding, right under a transaction.
      const first = body[block[0]].line;
      const prev = lastAnchor !== null ? body[block[0] - 1]?.line : undefined;
      const close = prev && prev.page === first.page && first.y - prev.y <= Math.max(first.h, prev.h) * 1.9;
      if (close) for (const k of block) if (usable(body[k])) owner[k] = lastAnchor;
      continue;
    }
    const centred = !dated[block[0]];
    for (const k of block) {
      if (dated[k] || !usable(body[k])) continue;
      if (anchors.length === 1) {
        owner[k] = anchors[0];
      } else if (centred) {
        const y = body[k].line.y;
        let best = anchors[0];
        for (const a of anchors) {
          if (Math.abs(body[a].line.y - y) < Math.abs(body[best].line.y - y) - 0.01) best = a;
        }
        owner[k] = best;
      } else {
        const above = anchors.filter((a) => a < k);
        owner[k] = above.length ? above[above.length - 1] : anchors[0];
      }
    }
    lastAnchor = anchors[anchors.length - 1];
  }

  // One row per dated line; undated lines that belong to nobody pass through
  // unchanged (gridToRows ignores them). Narration is kept in reading order.
  const rows: string[][] = [];
  for (let k = 0; k < body.length; k++) {
    if (!dated[k]) {
      if (owner[k] === null) rows.push(body[k].cells);
      continue;
    }
    const members = body.map((_, j) => j).filter((j) => owner[j] === k);
    const cells = [...body[k].cells];
    cells[descCol] = joinDescription(members.map((j) => body[j].cells[descCol] ?? ''));
    if (refCol !== undefined) {
      cells[refCol] = members.map((j) => body[j].cells[refCol] ?? '').filter(Boolean).join(' ');
    }
    rows.push(cells);
  }
  return rows;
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
