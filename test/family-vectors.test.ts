//
//  family-vectors.test.ts
//  md.vscode — the shared vectors every md app runs, against this port.
//
//  Both files are the apps' own, byte for byte. Two groups do not run here,
//  because nothing in this extension implements them: the `format` ops for
//  links, headings, lists, quotes and indentation, with `wrapTyped`; and
//  `capitalize`. Issue #16 leaves them out of scope.
//

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { toggleFormat, type FormatEdit, type InlineFormat } from '../src/editing/formatting';
import { smartEnter } from '../src/editing/smartEnter';

const load = (name: string) => JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'family', name), 'utf8'));

interface FormatVector { id: string; op: string; text: string; selectionStart: number; selectionEnd: number; expected: FormatEdit | null }
interface EnterVector {
  id: string; text: string; start: number; end: number;
  expected: { location: number; length: number; replacement: string; caret: number } | null;
}

const FORMATS: readonly string[] = ['bold', 'italic', 'strikethrough', 'code'] satisfies InlineFormat[];

describe('formatting-vectors.json', () => {
  const vectors = (load('formatting-vectors.json').format as FormatVector[]).filter((v) => FORMATS.includes(v.op));

  it('has the 44 inline vectors', () => expect(vectors).toHaveLength(44));

  it.each(vectors.map((v) => [v.id, v] as const))('%s', (_id, v) => {
    const [start, end] = [v.selectionStart, v.selectionEnd].sort((a, b) => a - b);
    expect(toggleFormat(v.text, start, end, v.op as InlineFormat)).toEqual(v.expected);
  });
});

describe('typing-vectors.json — enter', () => {
  const vectors = load('typing-vectors.json').enter as EnterVector[];

  it('has all 512 vectors', () => expect(vectors).toHaveLength(512));

  it.each(vectors.map((v) => [v.id, v] as const))('%s', (_id, v) => {
    const edit = smartEnter(v.text, v.start, v.end);
    if (v.expected === null) expect(edit).toBeNull();
    else expect(edit).toMatchObject(v.expected);
  });
});
