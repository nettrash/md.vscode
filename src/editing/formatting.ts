//
//  formatting.ts
//  md.vscode — Bold, Italic, Strikethrough and Inline Code, as a pure function.
//
//  A port of the inline half of the family's `MarkdownFormatting`; the
//  specification is md.win's `docs/formatting.md` §1, and
//  `test/fixtures/family/formatting-vectors.json` is its oracle, copied
//  verbatim from the apps. A disputed vector is changed in the reference
//  first, never here.
//
//  Offsets are UTF-16 code units and a line break is U+000A only, so a caller
//  with a CRLF document normalises it first (`LfText` does). "Blank" means
//  space, tab or line feed and nothing wider.
//

export type InlineFormat = 'bold' | 'italic' | 'strikethrough' | 'code';

export interface FormatEdit {
  /** The replaced range of the original text. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** The selection afterwards, in the resulting text. */
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

interface Spec {
  readonly marker: string;
  /** Whether runs of the marker character this long, before and after, are this format. */
  readonly present: (before: number, after: number) => boolean;
}

const atLeastTwo = (a: number, b: number): boolean => a >= 2 && b >= 2;
const bothOdd = (a: number, b: number): boolean => a % 2 === 1 && b % 2 === 1;
const bothOne = (a: number, b: number): boolean => a === 1 && b === 1;

/**
 * What each format looks for, in order. The first entry is the marker it
 * inserts; italic's `_` is recognised for removal only. Counting the whole run
 * is what lets the formats compose: italic on `**x**` sees two stars, which is
 * not italic, and wraps to `***x***`.
 */
const SPECS: Record<InlineFormat, readonly [Spec, ...Spec[]]> = {
  bold: [{ marker: '**', present: atLeastTwo }],
  italic: [{ marker: '*', present: bothOdd }, { marker: '_', present: bothOne }],
  strikethrough: [{ marker: '~~', present: atLeastTwo }],
  code: [{ marker: '`', present: bothOne }],
};

/** The run of `ch` ending at `p`, looking no further back than `floor`. */
function runBefore(text: string, p: number, ch: string, floor = 0): number {
  let n = 0;
  while (p - n - 1 >= floor && text[p - n - 1] === ch) n++;
  return n;
}

/** The run of `ch` starting at `p`, looking no further than `ceiling`. */
function runAfter(text: string, p: number, ch: string, ceiling = text.length): number {
  let n = 0;
  while (p + n < ceiling && text[p + n] === ch) n++;
  return n;
}

const isBlank = (c: string): boolean => c === ' ' || c === '\t' || c === '\n';

/** Toggle one format over `[start, end)`; an empty range is a caret. */
export function toggleFormat(text: string, start: number, end: number, format: InlineFormat): FormatEdit {
  const specs = SPECS[format];
  const { marker } = specs[0];
  const width = marker.length;
  const insertPair = (): FormatEdit => ({
    start, end: start, text: marker + marker, selectionStart: start + width, selectionEnd: start + width,
  });

  if (start === end) {
    // Between an empty pair of exactly this marker: take the pair out.
    if (runBefore(text, start, marker[0]) === width && runAfter(text, start, marker[0]) === width) {
      return { start: start - width, end: start + width, text: '', selectionStart: start - width, selectionEnd: start - width };
    }
    return insertPair();
  }

  // 1. The selection carries the markers itself.
  for (const spec of specs) {
    const lead = runAfter(text, start, spec.marker[0], end);
    const trail = runBefore(text, end, spec.marker[0], start);
    if (lead + trail < end - start && spec.present(lead, trail)) {
      const inner = text.slice(start + spec.marker.length, end - spec.marker.length);
      return { start, end, text: inner, selectionStart: start, selectionEnd: start + inner.length };
    }
  }

  // 2. The markers sit just outside the selection.
  for (const spec of specs) {
    if (spec.present(runBefore(text, start, spec.marker[0]), runAfter(text, end, spec.marker[0]))) {
      const from = start - spec.marker.length;
      const inner = text.slice(start, end);
      return { start: from, end: end + spec.marker.length, text: inner, selectionStart: from, selectionEnd: from + inner.length };
    }
  }

  // 3. Wrap what is selected, without its surrounding blanks.
  let a = start;
  let b = end;
  while (a < b && isBlank(text[a])) a++;
  while (b > a && isBlank(text[b - 1])) b--;
  if (a === b) return insertPair();
  return { start: a, end: b, text: marker + text.slice(a, b) + marker, selectionStart: a + width, selectionEnd: b + width };
}
