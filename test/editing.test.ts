//
//  editing.test.ts
//  md.vscode — the editing commands, driven against a fake editor.
//
//  The rules themselves are pinned by the family's vectors in
//  `family-vectors.test.ts`; this is what surrounds them: several selections,
//  fenced code, line endings, and which edits reach the document.
//

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';
import * as vscode from 'vscode';

import { continueList, looksLikeListItem, onEnter, toggleFormatting, toggleTasks } from '../src/editing/commands';
import { codeLines, parseWithLines } from '../src/render/parser';
import { open } from './fake-editor';
import { stubDocument, stubEditors } from './vscode-stub';

const informed = (vscode.window as unknown as { informed: string[] }).informed;
const executed = (vscode.commands as unknown as { executed: unknown[][] }).executed;

beforeEach(() => {
  informed.length = 0;
  executed.length = 0;
  stubEditors();
});

describe('codeLines', () => {
  const of = (source: string): number[] => [...codeLines(source)].sort((a, b) => a - b);

  it('takes in the fence lines, the body and an unclosed fence to the end', () => {
    expect(of('a\n```md\nb\n```\nc\n~~~\nd')).toEqual([1, 2, 3, 5, 6]);
  });

  it('takes in front matter, and a fence inside a quote', () => {
    expect(of('---\ntitle: A\n---\n> ```\n> b\n> ```\nc')).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('is not opened by a fence inside a comment', () => {
    expect(of('<!--\n```\n-->\ntext')).toEqual([]);
  });

  it('agrees with the renderer about where every fence in the examples starts', () => {
    const examples = path.join(__dirname, 'fixtures', 'examples');
    for (const name of readdirSync(examples)) {
      const source = readFileSync(path.join(examples, name), 'utf8');
      const code = codeLines(source);
      for (const { block, line } of parseWithLines(source)) {
        if (block.kind === 'quote') continue;
        expect(code.has(line), `${name}:${line + 1}`).toBe(block.kind === 'codeBlock' || block.kind === 'frontMatter');
      }
    }
  });
});

describe('toggleFormatting', () => {
  it('wraps the selection, keeps it selected, and takes the format off again', async () => {
    const { editor, show } = open('say ⟦hello⟧ now');
    await toggleFormatting(editor, 'bold');
    expect(show()).toBe('say **⟦hello⟧** now');
    await toggleFormatting(editor, 'bold');
    expect(show()).toBe('say ⟦hello⟧ now');
  });

  it('makes bold text bold italic', async () => {
    const { editor, show } = open('**⟦word⟧**');
    await toggleFormatting(editor, 'italic');
    expect(show()).toBe('***⟦word⟧***');
  });

  it('puts an empty pair around a caret', async () => {
    const { editor, show } = open('a ‸ b');
    await toggleFormatting(editor, 'code');
    expect(show()).toBe('a `‸` b');
  });

  it('formats every selection, on one line and across lines', async () => {
    const { editor, show, edits } = open('⟦one⟧ and ⟦two⟧\n⟦three⟧ ‸');
    await toggleFormatting(editor, 'strikethrough');
    expect(show()).toBe('~~⟦one⟧~~ and ~~⟦two⟧~~\n~~⟦three⟧~~ ~~‸~~');
    expect(edits()).toBe(1);
  });

  it('keeps CRLF, and leaves the line break out of a selection that ends with it', async () => {
    const { editor, show } = open('⟦one\r\n⟧two');
    await toggleFormatting(editor, 'bold');
    expect(show()).toBe('**⟦one⟧**\r\ntwo');
    const lines = open('⟦one\r\ntwo⟧');
    await toggleFormatting(lines.editor, 'bold');
    expect(lines.show()).toBe('**⟦one\r\ntwo⟧**');
  });

  it('keeps a backwards selection backwards', async () => {
    const { editor } = open('⟦one⟧');
    const [s] = editor.selections;
    editor.selections = [new vscode.Selection(s.end, s.start)];
    // The stub's Selection does not sort its ends; the real one does.
    Object.assign(editor.selections[0], { start: s.start, end: s.end });
    await toggleFormatting(editor, 'bold');
    expect(editor.selections[0].active).toMatchObject({ line: 0, character: 2 });
    expect(editor.selections[0].anchor).toMatchObject({ line: 0, character: 5 });
  });

  it('changes nothing in fenced code or front matter, and says so', async () => {
    for (const source of ['```\n⟦code⟧\n```', '---\ntitle: ⟦A⟧\n---\n', '⟦text\n```\ncode⟧\n```']) {
      const { editor, show } = open(source);
      await toggleFormatting(editor, 'bold');
      expect(show()).toBe(source);
      expect(informed.pop()).toContain('front matter');
    }
  });

  it('skips only the selection that is in code', async () => {
    const { editor, show } = open('⟦a⟧\n```\n⟦b⟧\n```\n⟦c⟧');
    await toggleFormatting(editor, 'bold');
    expect(show()).toBe('**⟦a⟧**\n```\n⟦b⟧\n```\n**⟦c⟧**');
  });

  it('changes nothing when two selections would rewrite the same marker', async () => {
    const { editor, show, edits } = open('*⟦a⟧*⟦b⟧*');
    await toggleFormatting(editor, 'italic');
    expect(show()).toBe('*⟦a⟧*⟦b⟧*');
    expect(edits()).toBe(0);
    expect(informed).toHaveLength(1);
  });

  it('leaves the selections alone when the document changed underneath', async () => {
    const { editor, show } = open('⟦a⟧', { stale: true });
    await toggleFormatting(editor, 'bold');
    expect(show()).toBe('⟦a⟧');
    expect(informed).toHaveLength(1);
  });
});

describe('toggleTasks', () => {
  const toggled = async (source: string): Promise<string> => {
    const { editor, show } = open(source);
    await toggleTasks(editor);
    return show();
  };

  it('ticks and clears the box on the caret’s line, whatever its marker', async () => {
    expect(await toggled('  - [ ] ship‸')).toBe('  - [x] ship‸');
    expect(await toggled('2) [X] ship‸')).toBe('2) [ ] ship‸');
    expect(await toggled('> > * [ ] ship‸')).toBe('> > * [x] ship‸');
    expect(await toggled('- [ ]‸')).toBe('- [x]‸');
  });

  it('ticks a mixed selection whole, then clears it, and keeps CRLF', async () => {
    const mixed = '⟦- [ ] a\r\n- [x] b\r\nprose\r\n- [ ] c⟧';
    const { editor, show } = open(mixed);
    await toggleTasks(editor);
    expect(show()).toBe('⟦- [x] a\r\n- [x] b\r\nprose\r\n- [x] c⟧');
    await toggleTasks(editor);
    expect(show()).toBe('⟦- [ ] a\r\n- [ ] b\r\nprose\r\n- [ ] c⟧');
  });

  it('toggles a line once however many carets are on it, and leaves out a line only reached at column 0', async () => {
    expect(await toggled('- [ ] ‸a ‸b')).toBe('- [x] ‸a ‸b');
    expect(await toggled('⟦- [ ] a\n⟧- [ ] b')).toBe('⟦- [x] a\n⟧- [ ] b');
  });

  it('changes nothing in fenced code, or where there is no task, and says so', async () => {
    for (const source of ['```\n- [ ] a‸\n```', '> ```\n> - [ ] a‸\n> ```', '- plain‸', 'a [ ] b‸', '- [ ]x‸']) {
      expect(await toggled(source)).toBe(source);
      expect(informed.pop()).toContain('no task');
    }
  });
});

describe('continueList', () => {
  const entered = async (source: string): Promise<string | null> => {
    const { editor, show } = open(source);
    return (await continueList(editor)) ? show() : null;
  };

  it('continues bullets, numbers, tasks and nested items', async () => {
    expect(await entered('- a‸')).toBe('- a\n- ‸');
    expect(await entered('9. a‸\n\nafter')).toBe('9. a\n10. ‸\n\nafter');
    expect(await entered('- [x] a‸')).toBe('- [x] a\n- [ ] ‸');
    expect(await entered('- a\n  - b‸')).toBe('- a\n  - b\n  - ‸');
    expect(await entered('\t- b‸')).toBe('\t- b\n\t- ‸');
  });

  it('splits an item in the middle, and replaces a selection', async () => {
    expect(await entered('- one‸ two')).toBe('- one\n- ‸ two');
    expect(await entered('- one⟦ two⟧ three')).toBe('- one\n- ‸ three');
  });

  it('ends the list on an empty item, and steps a nested one out', async () => {
    expect(await entered('- a\n- ‸')).toBe('- a\n‸');
    expect(await entered('- a\n  - ‸')).toBe('- a\n- ‸');
  });

  it('writes the document’s own line ending', async () => {
    expect(await entered('x\r\n- a‸\r\ny')).toBe('x\r\n- a\r\n- ‸\r\ny');
  });

  it('leaves Enter alone outside a list, in code, and with several carets', async () => {
    for (const source of ['prose‸', '2020.‸', '---‸', '```\n- a‸\n```', '---\ntags:\n- a‸\n---', '- a‸\n- b‸']) {
      expect(await entered(source), source).toBeNull();
    }
  });

  it('leaves quotes and table rows to VS Code, though the shared rules cover them', async () => {
    expect(await entered('> text‸')).toBeNull();
    expect(await entered('| a |\n|---|\n| b‸ |')).toBeNull();
    expect(await entered('> - item‸')).toBe('> - item\n> - ‸');
  });
});

describe('onEnter', () => {
  it('types an ordinary newline whenever no list was continued', async () => {
    const { editor } = open('prose‸');
    const documents = { ...stubDocument('/a.md'), ...editor.document };
    Object.defineProperty(vscode.window, 'activeTextEditor', { configurable: true, get: () => ({ ...editor, document: documents }) });
    await onEnter();
    expect(executed).toEqual([['type', { text: '\n' }]]);

    const stale = open('- a‸', { stale: true });
    Object.defineProperty(vscode.window, 'activeTextEditor', { configurable: true, get: () => stale.editor });
    await onEnter();
    expect(executed).toHaveLength(2);

    const list = open('- a‸');
    Object.defineProperty(vscode.window, 'activeTextEditor', { configurable: true, get: () => list.editor });
    await onEnter();
    expect(executed).toHaveLength(2);
    expect(list.show()).toBe('- a\n- ‸');
  });
});

describe('taking the Enter key', () => {
  it('is only on a line that may be a list item, and misses none that continues', async () => {
    for (const line of ['- a', '* a', '+ a', '1. a', '12) a', '  - [ ] a', '> - a', '> > 3. a', '- ']) {
      expect(looksLikeListItem(line), line).toBe(true);
    }
    for (const line of ['', 'text', '# a', '-a', '1.a', '**a** b', '| a |', '> quote', '[^1]: a']) {
      expect(looksLikeListItem(line), line).toBe(false);
      expect(await continueList(open(`${line}‸`).editor), line).toBe(false);
    }
  });
});
