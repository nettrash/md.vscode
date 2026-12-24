//
//  tables.ts
//  md.vscode — Format Table and the grid behind Insert Table….
//
//  Pure. Which lines are a table is the parser's answer (`tableAround`), so a
//  thing md draws as text is never "formatted". The cells are cut here rather
//  than taken from the parser because the parser hands back what a cell *means*:
//  unescaped, and without the cells past the header's last column. Formatting
//  works on what the author wrote and only ever moves the space around it.
//

import { tableAround } from '../render/parser';
import { trimWS } from '../render/text';
import { LfText, type Place, type Replacement, type Span } from './plan';

/** One row's cells as written, cut exactly where the renderer's `splitTableRow` cuts them. */
export function rawCells(row: string): string[] {
  let t = trimWS(row);
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  const cells: string[] = [];
  let from = 0;
  for (let k = 0; k < t.length; k++) {
    if (t[k] === '\\') k++;
    else if (t[k] === '|') {
      cells.push(trimWS(t.slice(from, k)));
      from = k + 1;
    }
  }
  cells.push(trimWS(t.slice(from)));
  return cells;
}

/** Characters an editor's monospaced font draws two columns wide. */
const WIDE = /^(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}|\p{Extended_Pictographic}\ufe0f)/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function columnsOf(text: string): number {
  let width = 0;
  for (const { segment } of graphemes.segment(text)) width += WIDE.test(segment) ? 2 : 1;
  return width;
}

type Align = 'left' | 'center' | 'right';

function pad(cell: string, width: number, align: Align): string {
  const space = width - columnsOf(cell);
  const before = align === 'right' ? space : align === 'center' ? Math.floor(space / 2) : 0;
  return ' '.repeat(before) + cell + ' '.repeat(space - before);
}

/** Line the columns up. `rows` are header, delimiter, then body; each comes back as one line. */
function formatRows(rows: readonly string[]): string[] {
  const cells = rows.map(rawCells);
  const delimiters = cells[1];
  const aligns = delimiters.map((d): Align => (!d.endsWith(':') ? 'left' : d.startsWith(':') ? 'center' : 'right'));
  // A row may hold more cells than the header. md does not draw those, but they
  // are the author's text, so they are kept and lined up like the rest.
  const widths = Array.from({ length: Math.max(...cells.map((row) => row.length)) }, (_, column) =>
    Math.max(3, ...cells.map((row, k) => (k === 1 ? 0 : columnsOf(row[column] ?? '')))),
  );
  return rows.map((row, k) => {
    // The renderer takes a last `\|` for the closing pipe and GitHub does not,
    // so there is no rewriting such a row that keeps both readings.
    if (/(?<!\\)(?:\\\\)*\\\|$/.test(trimWS(row))) return trimWS(row);
    const written = cells[k];
    const count = Math.max(written.length, delimiters.length);
    const line = Array.from({ length: count }, (_, column) => {
      const width = widths[column];
      if (k !== 1) return pad(written[column] ?? '', width, aligns[column] ?? 'left');
      // `:---` and `---` both stay what they were.
      const left = written[column].startsWith(':') ? ':' : '-';
      const right = written[column].endsWith(':') ? ':' : '-';
      return left + '-'.repeat(width - 2) + right;
    });
    return `| ${line.join(' | ')} |`;
  });
}

/** Where a caret goes when its line is re-spaced: after the same characters, spaces aside. */
function follow(before: string, after: string, character: number): number {
  const addedPipe = after.startsWith('|') && !before.startsWith('|') ? 1 : 0;
  let count = before.slice(0, character).replace(/\s/g, '').length;
  if (count > 0) count += addedPipe;
  let at = 0;
  while (count > 0 && at < after.length) {
    if (!/\s/.test(after[at])) count--;
    at++;
  }
  return at;
}

export interface TablePlan {
  readonly edits: readonly Replacement[];
  readonly selections: readonly Span[];
}

/** Line up every table a selection's caret end is in, or `null` when none is in one. */
export function planTables(source: string, selections: readonly Span[], carets: readonly Place[]): TablePlan | null {
  const { lines } = new LfText(source);
  const changed = new Map<number, string>();
  let found = false;
  let last = -1;
  for (const line of [...new Set(carets.map((caret) => caret.line))].sort((a, b) => a - b)) {
    if (line <= last) continue;
    const table = tableAround(source, line);
    if (table === null) continue;
    found = true;
    last = table.last;
    // Each line keeps its own quote markers and indentation.
    const prefix = new RegExp(`^(?: *> ?){${table.quoteDepth}}[ \\t]*`);
    const rows = lines.slice(table.first, table.last + 1);
    const prefixes = rows.map((row) => prefix.exec(row)?.[0] ?? '');
    formatRows(rows.map((row, k) => row.slice(prefixes[k].length))).forEach((text, k) => {
      if (prefixes[k] + text !== rows[k]) changed.set(table.first + k, prefixes[k] + text);
    });
  }
  if (!found) return null;

  const moved = (place: Place): Place => {
    const after = changed.get(place.line);
    return after === undefined ? place : { line: place.line, character: follow(lines[place.line], after, place.character) };
  };
  return {
    edits: [...changed].map(([line, text]) => ({ start: { line, character: 0 }, end: { line, character: lines[line].length }, text })),
    selections: selections.map((span) => ({ start: moved(span.start), end: moved(span.end) })),
  };
}

/** `3 x 2`, `3×2` or `3, 2` as columns and rows, or `null`. */
export function parseTableSize(answer: string): { columns: number; rows: number } | null {
  const match = /^\s*(\d{1,3})\s*[x×*,\s]\s*(\d{1,3})\s*$/i.exec(answer);
  if (match === null) return null;
  const [columns, rows] = [Number(match[1]), Number(match[2])];
  return columns >= 1 && columns <= 20 && rows >= 1 && rows <= 100 ? { columns, rows } : null;
}

/** An empty table as a snippet: Tab goes through the header, then the cells. */
export function tableSnippet(columns: number, rows: number): string {
  const names = Array.from({ length: columns }, (_, k) => `Column ${k + 1}`);
  let stop = 0;
  const row = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return [
    row(names.map((name) => `\${${++stop}:${name}}`)),
    row(names.map((name) => '-'.repeat(name.length))),
    ...Array.from({ length: rows }, () => row(names.map((name) => `\${${++stop}}${' '.repeat(name.length)}`))),
  ].join('\n');
}
