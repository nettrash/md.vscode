//
//  smartEnter.ts
//  md.vscode — what Enter does in a list, a quote or a table, as a pure function.
//
//  A port of `enter` from the family's `SmartTyping`; the section numbers in
//  the comments (§0.3, §1.1 …) are those of md.win's `docs/smart-typing.md`,
//  so a reader can put the two side by side. All 512 `enter` vectors of
//  `test/fixtures/family/typing-vectors.json`, copied verbatim from the apps,
//  run against it. Where a comment here and a vector disagree the vector wins,
//  and a disputed one is changed in the reference first, never here.
//
//  WHY IT HAS ITS OWN LINE RULES AND DOES NOT CALL `src/render/parser.ts`
//  ----------------------------------------------------------------------
//  The specification differs from the renderer on purpose: a bare `-` or
//  `2020.` at a line's end is content here, because Enter must not delete it,
//  and unfinished front matter already counts as front matter. The apps keep
//  the two apart for the same reason, so "fixing" one to match the other would
//  break the vectors.
//
//  The whole function is ported, quotes and tables included, because the
//  branches share their context rules and the vectors cover them together. The
//  editor applies only the edits whose `kind` is `list`; see `commands.ts`.
//
//  Offsets are UTF-16 code units. `charCodeAt` past the end is NaN, which every
//  comparison below rejects, so no walk needs a bounds check of its own.
//

const SP = 0x20;
const TAB = 0x09;
const CR = 0x0d;
const LF = 0x0a;
const GT = 0x3e;
const PIPE = 0x7c;
const BACKSLASH = 0x5c;
const DASH = 0x2d;
const STAR = 0x2a;
const UNDERSCORE = 0x5f;
const HASH = 0x23;
const BACKTICK = 0x60;
const TILDE = 0x7e;

/**
 * Replace `[location, location + length)` of the original text with
 * `replacement` and put the caret at `caret`, an offset into the result.
 */
export interface EnterEdit {
  readonly location: number;
  readonly length: number;
  readonly replacement: string;
  readonly caret: number;
  /** Which rule produced it. */
  readonly kind: 'list' | 'quote' | 'table';
}

// MARK: - §0.3 whitespace

function isWS(u: number): boolean {
  return (
    u === TAB || u === SP || u === 0xa0 || u === 0x1680 ||
    (u >= 0x2000 && u <= 0x200b) || u === 0x202f || u === 0x205f || u === 0x3000
  );
}

function trim(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && isWS(s.charCodeAt(a))) a++;
  while (b > a && isWS(s.charCodeAt(b - 1))) b--;
  return s.slice(a, b);
}

const isBlank = (s: string): boolean => trim(s) === '';

function leadingSpaces(s: string): number {
  let i = 0;
  while (s.charCodeAt(i) === SP) i++;
  return i;
}

// MARK: - §0.12 block tests on one line

function isThematicBreak(s: string): boolean {
  let n = 0;
  let ch = -1;
  for (let i = 0; i < s.length; i++) {
    const u = s.charCodeAt(i);
    if (u === SP || u === TAB) continue;
    if (u !== DASH && u !== STAR && u !== UNDERSCORE) return false;
    if (ch === -1) ch = u;
    else if (u !== ch) return false;
    n++;
  }
  return n >= 3;
}

const isHeading = (s: string): boolean => /^ *#{1,6}(?: |$)/.test(s);

function isPageBreak(s: string): boolean {
  const t = trim(s);
  return t === '\\newpage' || t === '\\pagebreak';
}

const isFootnoteDefinition = (s: string): boolean => /^\[\^[A-Za-z0-9_-]+\]:/.test(trim(s));

const isCommentStart = (s: string): boolean => s.startsWith('<!--', leadingSpaces(s));

// MARK: - §0.11 prefix grammar

interface Marker {
  /** The bullet character, or `null` for an ordered marker. */
  readonly bullet: string | null;
  readonly number: number;
  readonly delimiter: string;
}

/** The prefix of one line, as offsets into it: indent, quotes, indent, marker, box. */
interface Prefix {
  readonly indent0End: number;
  /** After the first indent and the quotes: where the "inner text" starts (§0.13). */
  readonly quotesEnd: number;
  readonly indent1End: number;
  /** Offset within the quotes at which the last `>` group starts (§1.3c). */
  readonly lastQuote: number;
  readonly depth: number;
  readonly marker: Marker | null;
  /** The line has a task box, followed by a space or ending the line. */
  readonly hasBox: boolean;
  /** Where the content starts. */
  readonly prefixEnd: number;
  /** The parser's nesting level: half the indent, in columns. */
  readonly level: number;
}

/**
 * A marker or box counts as prefix only when a space follows it: one at the
 * end of the line is content, or Enter would delete a line reading `2020.`.
 */
function parsePrefix(s: string): Prefix {
  let i = 0;
  let tabbed = false;
  for (; s.charCodeAt(i) === SP || s.charCodeAt(i) === TAB; i++) {
    if (s.charCodeAt(i) === TAB) tabbed = true;
  }
  const indent0End = i;

  // Quotes only when the indent holds no tab, as the parser has it.
  let lastQuote = 0;
  let depth = 0;
  while (!tabbed) {
    let j = i;
    while (s.charCodeAt(j) === SP) j++;
    if (s.charCodeAt(j) !== GT) break;
    lastQuote = i - indent0End;
    j++;
    if (s.charCodeAt(j) === SP) j++;
    i = j;
    depth++;
  }
  const quotesEnd = i;
  if (depth > 0) while (s.charCodeAt(i) === SP || s.charCodeAt(i) === TAB) i++;
  const indent1End = i;

  let columns = 0;
  for (let k = depth > 0 ? quotesEnd : 0; k < indent1End; k++) {
    columns += s.charCodeAt(k) === TAB ? 4 - (columns % 4) : 1;
  }

  let marker: Marker | null = null;
  let hasBox = false;
  let prefixEnd = indent1End;
  // The thematic break is tested first, as the parser does.
  const match = isThematicBreak(s.slice(quotesEnd)) ? null : /^(?:([-*+])|([0-9]{1,9})([.)])) +/.exec(s.slice(indent1End));
  if (match !== null) {
    marker = { bullet: match[1] ?? null, number: Number(match[2] ?? 0), delimiter: match[3] ?? '' };
    prefixEnd += match[0].length;
    const box = /^\[[ xX]\]( +|$)/.exec(s.slice(prefixEnd));
    if (box !== null) {
      hasBox = true;
      // A box that is the whole content stays content for the caret test, so
      // Enter after `- [ ]` continues the checklist (§0.11).
      if (box[1] !== '') prefixEnd += box[0].length;
    }
  }
  return { indent0End, quotesEnd, indent1End, lastQuote, depth, marker, hasBox, prefixEnd, level: Math.floor(columns / 2) };
}

// MARK: - §0.2 lines

interface Line {
  readonly start: number;
  /** Excludes the terminator. */
  readonly end: number;
  readonly text: string;
  readonly prefix: Prefix;
}

/** The document's lines, each with its prefix parsed at most once. */
function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  const add = (start: number, end: number): void => {
    const line = text.slice(start, end);
    let prefix: Prefix | undefined;
    lines.push({ start, end, text: line, get prefix() { return (prefix ??= parsePrefix(line)); } });
  };
  let start = 0;
  for (const terminator of text.matchAll(/\r\n|\r|\n/g)) {
    add(start, terminator.index);
    start = terminator.index + terminator[0].length;
  }
  add(start, text.length);
  return lines;
}

const inner = (line: Line): string => line.text.slice(line.prefix.quotesEnd);

// MARK: - §0.13 table grammar

function splitCells(row: string): string[] {
  let r = trim(row);
  if (r.charCodeAt(0) === PIPE) r = r.slice(1);
  if (r.charCodeAt(r.length - 1) === PIPE) r = r.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  let escaped = false;
  for (let i = 0; i < r.length; i++) {
    const u = r.charCodeAt(i);
    if (escaped) {
      cell += u === PIPE ? '|' : '\\' + r[i];
      escaped = false;
    } else if (u === BACKSLASH) {
      escaped = true;
    } else if (u === PIPE) {
      cells.push(trim(cell));
      cell = '';
    } else {
      cell += r[i];
    }
  }
  if (escaped) cell += '\\';
  cells.push(trim(cell));
  return cells;
}

function isTablePair(header: string, delimiter: string): boolean {
  if (!header.includes('|') || parsePrefix(header).marker !== null) return false;
  if (isHeading(header) || isFootnoteDefinition(header) || isCommentStart(header)) return false;
  // `- x` is a list item to a writer, while `- | -` is a delimiter row.
  const prefix = parsePrefix(delimiter);
  if (prefix.marker !== null && !delimiter.includes('|', prefix.prefixEnd)) return false;
  const cells = splitCells(delimiter);
  return cells.every((cell) => /^:*-[-:]*$/.test(cell)) && splitCells(header).length === cells.length;
}

/** The table whose rows include line `k`, or `null`. */
function tableAt(lines: readonly Line[], code: readonly boolean[], k: number): { header: number; columns: number } | null {
  const { depth } = lines[k].prefix;
  let top = k;
  while (top > 0 && !isBlank(lines[top - 1].text) && lines[top - 1].prefix.depth === depth && !code[top - 1]) top--;
  let h = top;
  while (h <= k) {
    if (h + 1 >= lines.length || lines[h + 1].prefix.depth !== depth || !isTablePair(inner(lines[h]), inner(lines[h + 1]))) {
      h++;
      continue;
    }
    // The table runs while the lines below hold a pipe. A line without one
    // ends it and is no header itself, so the search resumes below that line.
    let ended = -1;
    for (let j = h + 2; j <= k; j++) {
      if (!lines[j].text.includes('|')) {
        ended = j;
        break;
      }
    }
    if (ended < 0) return { header: h, columns: splitCells(inner(lines[h])).length };
    h = ended + 1;
  }
  return null;
}

// MARK: - §0.10 fences, comments and front matter

/**
 * The closed front matter's last line, or -1 — and whether line `c` is inside
 * front matter that is still being written, which counts as code too.
 */
function scanFrontMatter(lines: readonly Line[], c: number): { end: number; tentative: boolean } {
  const none = { end: -1, tentative: false };
  const opener = trim(lines[0].text);
  if (opener !== '---' && opener !== '+++') return none;
  const yaml = opener === '---';
  const separator = yaml ? ':' : '=';
  const closes = (line: Line): boolean => {
    const t = trim(line.text);
    return t === opener || (yaml && t === '...');
  };
  const isField = (t: string): boolean => {
    const at = t.indexOf(separator);
    return at > 0 && t.charCodeAt(0) !== HASH && t.charCodeAt(0) !== DASH && !isBlank(t.slice(0, at));
  };

  if (lines.length > 1 && !isBlank(lines[1].text)) {
    const close = lines.findIndex((line, k) => k > 0 && closes(line));
    if (close > 0 && lines.slice(1, close).some((line) => isField(trim(line.text)))) return { end: close, tentative: false };
  }

  // A block already closed above the caret is complete and was rejected: prose.
  if (c < 1 || lines.slice(1, c).some(closes)) return none;
  let fieldSeen = false;
  for (const line of lines.slice(1, c + 1)) {
    const t = trim(line.text);
    if (isField(t)) {
      fieldSeen = true;
      continue;
    }
    // A comment, or a YAML list item, counts only under a field: directly
    // under a bare `---` it is Markdown.
    const first = t.charCodeAt(0);
    if (!(fieldSeen && (first === HASH || (first === DASH && yaml)))) return none;
  }
  return { end: -1, tentative: true };
}

/** For each line up to `c`, whether it is front matter, fence or comment; quote depth 0 only. */
function scanCode(lines: readonly Line[], c: number): boolean[] {
  const code = new Array<boolean>(c + 1).fill(false);
  const matter = scanFrontMatter(lines, c);
  let fence: { ch: number; length: number } | null = null;
  let comment = false;
  for (let k = 0; k <= c; k++) {
    if (k <= matter.end) {
      code[k] = true;
      continue;
    }
    const s = lines[k].text;
    const indent = leadingSpaces(s);
    const ch = s.charCodeAt(indent);
    let run = 0;
    while (s.charCodeAt(indent + run) === ch) run++;
    if (fence !== null) {
      code[k] = true;
      if (ch === fence.ch && run >= fence.length && isBlank(s.slice(indent + run))) fence = null;
    } else if (comment) {
      code[k] = true;
      comment = !s.includes('-->');
    } else if (indent <= 3 && run >= 3 && (ch === TILDE || (ch === BACKTICK && !s.includes('`', indent + run)))) {
      code[k] = true;
      fence = { ch, length: run };
    } else if (isCommentStart(s)) {
      code[k] = true;
      comment = !s.includes('-->');
    }
  }
  if (matter.tentative) code[c] = true;
  return code;
}

// MARK: - §1 enter

function markerAfter(m: Marker): string {
  if (m.bullet !== null) return `${m.bullet} `;
  // Nine digits is the most a marker may have, so the last number repeats.
  return `${Math.min(m.number + 1, 999_999_999)}${m.delimiter} `;
}

/** §1.3a — the item an empty nested one steps out to, or `null`. */
function ancestorOf(lines: readonly Line[], code: readonly boolean[], c: number): Line | null {
  const { depth, level } = lines[c].prefix;
  for (let k = c - 1; k >= 0; k--) {
    const line = lines[k];
    const text = inner(line);
    if (isBlank(text) || line.prefix.depth !== depth || code[k] || tableAt(lines, code, k) !== null) return null;
    if (isThematicBreak(text) || isHeading(text) || isPageBreak(text)) return null;
    if (line.prefix.marker !== null && line.prefix.level < level) return line;
  }
  return null;
}

/** An offset that would split a CR LF or a surrogate pair. */
function splitsPair(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return (before === CR && after === LF) || (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}

/** What Enter does over `[selectionStart, selectionEnd)`: the edit to apply, or `null` for a plain newline. */
export function smartEnter(original: string, selectionStart: number, selectionEnd: number): EnterEdit | null {
  const start = Math.min(selectionStart, selectionEnd);
  const end = Math.max(selectionStart, selectionEnd);
  if (start < 0 || end > original.length || splitsPair(original, start) || splitsPair(original, end)) return null;

  // Every rule reads the text as it stands once the selection is deleted.
  const removed = end - start;
  const lines = splitLines(original.slice(0, start) + original.slice(end));
  const c = lines.findIndex((l) => l.start <= start && start <= l.end);
  if (c < 0) return null;
  const code = scanCode(lines, c);
  if (code[c]) return null;

  const line = lines[c];
  const p = line.prefix;

  // §1.1 table row
  const table = /[\r\n]/.test(original.slice(start, end)) ? null : tableAt(lines, code, c);
  if (table !== null) return tableEnter(original, lines, c, table, start, removed);

  if (start - line.start < p.prefixEnd) return null; // §1.2
  if (p.marker === null && p.depth === 0) return null; // §1.5
  const kind = p.marker !== null ? 'list' : 'quote';

  // §1.3 empty item
  if (isBlank(line.text.slice(p.prefixEnd))) {
    const replaceHead = (text: string): EnterEdit => ({
      location: line.start, length: start - line.start + removed, replacement: text, caret: line.start + text.length, kind,
    });
    if (p.marker === null) return replaceHead(p.lastQuote === 0 ? '' : line.text.slice(0, p.indent0End + p.lastQuote));
    const ancestor = ancestorOf(lines, code, c);
    if (ancestor === null) return replaceHead(p.depth > 0 ? line.text.slice(0, p.quotesEnd) : '');
    const a = ancestor.prefix;
    return replaceHead(ancestor.text.slice(0, a.indent1End) + markerAfter(a.marker as Marker) + (a.hasBox ? '[ ] ' : ''));
  }

  // §1.4 continue
  const next = '\n' + line.text.slice(0, p.indent1End) + (p.marker === null ? '' : markerAfter(p.marker)) + (p.hasBox ? '[ ] ' : '');
  return { location: start, length: removed, replacement: next, caret: start + next.length, kind };
}

function tableEnter(
  original: string,
  lines: readonly Line[],
  c: number,
  table: { header: number; columns: number },
  start: number,
  removed: number,
): EnterEdit | null {
  const kind = 'table';
  const line = lines[c];
  const p = line.prefix;
  const row = line.text.slice(0, p.indent1End) + '|' + '  |'.repeat(table.columns);
  const intoRow = p.indent1End + 2;
  const insertAfter = (lineEnd: number): EnterEdit => {
    const at = lineEnd + removed;
    // With a selection, one edit deletes it and adds the row.
    const location = removed === 0 ? at : start;
    const tail = removed === 0 ? '' : original.slice(start + removed, at);
    return { location, length: at - location, replacement: `${tail}\n${row}`, caret: location + tail.length + 1 + intoRow, kind };
  };

  if (c === table.header) {
    // At column 0 a plain newline pushes the table down.
    return start === line.start ? null : insertAfter(lines[c + 1].end);
  }
  if (removed === 0) {
    const below = lines[c + 1];
    const continues = below !== undefined && below.prefix.depth === p.depth && below.text.includes('|');
    // A blank last row ends the table; in the middle it would orphan the rest.
    if (!continues && splitCells(inner(line)).every((cell) => cell === '')) {
      const quotes = p.depth > 0 ? line.text.slice(0, p.quotesEnd) : '';
      return { location: line.start, length: line.end - line.start, replacement: quotes, caret: line.start + quotes.length, kind };
    }
    // Column 0 of a body row: the new row goes above it.
    if (c >= table.header + 2 && start === line.start) {
      return { location: line.start, length: 0, replacement: `${row}\n`, caret: line.start + intoRow, kind };
    }
  }
  return insertAfter(line.end);
}
