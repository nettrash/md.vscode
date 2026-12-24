//
//  plan.ts
//  md.vscode — from the editor's selections to one set of edits.
//
//  Pure: `commands.ts` hands it the document's text and selections and applies
//  what comes back. Everything is computed on LF text, which is what the family
//  rules are written for, and handed over as line/character positions, which do
//  not depend on the document's line endings.
//

import { codeLines } from '../render/parser';
import { toggleFormat, type FormatEdit, type InlineFormat } from './formatting';

export interface Place {
  readonly line: number;
  readonly character: number;
}

export interface Span {
  readonly start: Place;
  readonly end: Place;
}

export interface Replacement extends Span {
  /** With LF line breaks; the caller writes the document's own. */
  readonly text: string;
}

/** A document's text with LF line breaks, and the arithmetic between its offsets and places. */
export class LfText {
  readonly text: string;
  readonly lines: readonly string[];
  private readonly starts: number[] = [];

  constructor(source: string) {
    this.lines = source.split(/\r\n|\r|\n/);
    this.text = this.lines.join('\n');
    let at = 0;
    for (const line of this.lines) {
      this.starts.push(at);
      at += line.length + 1;
    }
  }

  offsetAt(place: Place): number {
    return this.starts[place.line] + place.character;
  }

  placeAt(offset: number): Place {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low, character: offset - this.starts[low] };
  }
}

/**
 * The lines a selection touches. One that ends at column 0 leaves that last
 * line out, as the family's line commands have it.
 */
function touchedLines(span: Span): number[] {
  const last = span.end.character === 0 && span.end.line > span.start.line ? span.end.line - 1 : span.end.line;
  return Array.from({ length: last - span.start.line + 1 }, (_, k) => span.start.line + k);
}

export type SelectionPlan =
  | { readonly kind: 'edit'; readonly edits: readonly Replacement[]; readonly selections: readonly Span[] }
  /** No selection can be edited: each touches fenced code or front matter, or was declined. */
  | { readonly kind: 'none' }
  /** Two selections would rewrite the same marker. */
  | { readonly kind: 'overlap' };

/** Toggle a format over every selection. One that touches code or front matter is left as it is. */
export function planFormat(source: string, selections: readonly Span[], format: InlineFormat): SelectionPlan {
  return planEach(source, selections, (text, start, end) => toggleFormat(text, start, end, format));
}

/** A URL from the clipboard as a Markdown link can hold it, or `null` when it is not one. */
export function linkTarget(clipboard: string): string | null {
  const url = clipboard.trim();
  if (!/^(?:https?:\/\/|mailto:)\S+$/i.test(url)) return null;
  // md ends a link's address at the first `)`, so parentheses are encoded.
  return url.replace(/[()<>"`]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Make every selection a link to `url`. A caret gets an empty label to type in.
 * A selection holding `]` or a blank line cannot be a label, and is left as it is.
 */
export function planLinks(source: string, selections: readonly Span[], url: string): SelectionPlan {
  return planEach(source, selections, (text, start, end) => {
    const selected = text.slice(start, end);
    const label = selected.trim();
    if (label.includes(']') || /\n[ \t]*\n/.test(label)) return null;
    const a = label === '' ? start : start + selected.indexOf(label);
    const link = `[${label}](${url})`;
    const caret = label === '' ? a + 1 : a + link.length;
    return { start: a, end: a + label.length, text: link, selectionStart: caret, selectionEnd: caret };
  });
}

/** One edit per selection, on LF offsets, and the selections as they are after all of them. */
function planEach(
  source: string,
  selections: readonly Span[],
  transform: (text: string, start: number, end: number) => FormatEdit | null,
): SelectionPlan {
  const doc = new LfText(source);
  const code = codeLines(source);
  const planned = selections
    .map((span, index) => {
      const start = doc.offsetAt(span.start);
      const end = doc.offsetAt(span.end);
      const edit = touchedLines(span).some((line) => code.has(line)) ? null : transform(doc.text, start, end);
      return { index, start, end, edit };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const edits: Replacement[] = [];
  const after: { index: number; start: number; end: number }[] = [];
  let result = '';
  let copied = 0;
  for (const { index, start, end, edit } of planned) {
    // How far the edits before this one have moved the text.
    const shift = result.length - copied;
    if (edit === null) {
      after.push({ index, start: start + shift, end: end + shift });
      continue;
    }
    if (edit.start < copied) return { kind: 'overlap' };
    edits.push({ start: doc.placeAt(edit.start), end: doc.placeAt(edit.end), text: edit.text });
    after.push({ index, start: edit.selectionStart + shift, end: edit.selectionEnd + shift });
    result += doc.text.slice(copied, edit.start) + edit.text;
    copied = edit.end;
  }
  if (edits.length === 0) return { kind: 'none' };

  const resulting = new LfText(result + doc.text.slice(copied));
  return {
    kind: 'edit',
    edits,
    selections: after
      .sort((a, b) => a.index - b.index)
      .map(({ start, end }) => ({ start: resulting.placeAt(start), end: resulting.placeAt(end) })),
  };
}

/** Everything up to the character inside a task's box, and that character. */
const TASK = /^((?: *>)*[ \t]*(?:[-*+]|[0-9]{1,9}[.)]) +\[)([ xX])\](?= |$)/;

/**
 * Tick or clear the boxes on the lines the selections touch. A mixed set is
 * ticked first and cleared by the next call, the way the family's toggles treat
 * a mixed selection. Empty when there is no task to toggle.
 */
export function planTasks(source: string, selections: readonly Span[]): Replacement[] {
  const { lines } = new LfText(source);
  const code = codeLines(source);
  const boxes = [...new Set(selections.flatMap(touchedLines))].flatMap((line) => {
    const match = code.has(line) ? null : TASK.exec(lines[line]);
    return match === null ? [] : [{ line, character: match[1].length, ticked: match[2] !== ' ' }];
  });
  const tick = boxes.some((box) => !box.ticked);
  return boxes
    .filter((box) => box.ticked !== tick)
    .map(({ line, character }) => ({ start: { line, character }, end: { line, character: character + 1 }, text: tick ? 'x' : ' ' }));
}
