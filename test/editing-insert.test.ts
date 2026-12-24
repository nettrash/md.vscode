//
//  editing-insert.test.ts
//  md.vscode — tables, footnotes, notes, diagrams and pasted URLs.
//

import { beforeEach, describe, expect, it } from 'vitest';
import * as vscode from 'vscode';

import { formatTables, insertDiagram, insertFootnote, insertNote, insertTable, pasteUrl } from '../src/editing/commands';
import { DIAGRAMS, nextFootnoteId } from '../src/editing/insert';
import { parseTableSize, planTables } from '../src/editing/tables';
import { inline } from '../src/render/inline';
import { parse } from '../src/render/parser';
import { open } from './fake-editor';
import { answers } from './vscode-stub';

const informed = (vscode.window as unknown as { informed: string[] }).informed;
// The stub's state lives per module registry; the aliased `vscode` is this one.
const stubbed = (vscode as unknown as { answers: typeof answers }).answers;

beforeEach(() => {
  informed.length = 0;
  Object.assign(stubbed, { clipboard: '', input: undefined, pick: undefined });
});

const run = async (command: (editor: ReturnType<typeof open>['editor']) => Promise<void>, source: string): Promise<string> => {
  const { editor, show } = open(source);
  await command(editor);
  return show();
};

/** A refusal: the document as it was, and one message. */
const refuses = async (command: Parameters<typeof run>[0], source: string): Promise<void> => {
  expect(await run(command, source), source).toBe(source);
  expect(informed.splice(0), source).toHaveLength(1);
};

describe('formatTables', () => {
  it('lines up the columns and keeps each alignment as it was spelled', async () => {
    expect(await run(formatTables, 'Name|Qty|Mid|Left‸\n---|--:|:-:|:--\napple|5|x|y\nfig|1000|long one|z')).toBe(
      '| Name  |  Qty |   Mid    | Left‸ |\n| ----- | ---: | :------: | :--- |\n| apple |    5 |    x     | y    |\n| fig   | 1000 | long one | z    |',
    );
  });

  it('keeps cells past the last column, escaped pipes, and pads short rows', async () => {
    expect(await run(formatTables, '|a|b|\n|-|-|\n|1‸|2|3|\n|x\\|y|\n')).toBe(
      '| a    | b   |\n| ---- | --- |\n| 1‸    | 2   | 3   |\n| x\\|y |     |\n',
    );
  });

  it('keeps indentation, quote markers and CRLF, and touches no other table', async () => {
    expect(await run(formatTables, '- item\r\n\r\n  |a|b|\r\n  |-|-|\r\n  |1|2‸|\r\n\r\n|c|\r\n|-|')).toBe(
      '- item\r\n\r\n  | a   | b   |\r\n  | --- | --- |\r\n  | 1   | 2‸   |\r\n\r\n|c|\r\n|-|',
    );
    expect(await run(formatTables, '> text\n>\n> > |a|\n> > |-|\n> > |‸1|')).toBe('> text\n>\n> > | a   |\n> > | --- |\n> > |‸ 1   |');
  });

  it('counts a wide character as two columns', async () => {
    expect(await run(formatTables, '|a‸|b|\n|-|-|\n|日本語|x|')).toBe('| a‸      | b   |\n| ------ | --- |\n| 日本語 | x   |');
  });

  it('formats the table of every caret', async () => {
    expect(await run(formatTables, '|a‸|\n|-|\n\n|b‸|\n|-|')).toBe('| a‸   |\n| --- |\n\n| b‸   |\n| --- |');
  });

  it('refuses where md draws no table', async () => {
    await refuses(formatTables, 'prose‸');
    await refuses(formatTables, 'prose\n|a‸|b|\n|-|-|');
    await refuses(formatTables, '```\n|a‸|\n|-|\n```');
    await refuses(formatTables, '---\nt: 1\n|a‸|\n|-|\n---');
    await refuses(formatTables, '|a|\n|-|\n\n‸');
  });

  it('never changes what a table says, and is done after one go', () => {
    // A fixed generator, so a failure can be run again.
    let seed = 16;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const pieces = ['a', 'bc', ' ', '  ', '|', '|', '\\|', '\\', '`', '日', '👩‍👩‍👧', 'é', '-', ':', '**x**', '\t'];
    const some = (n: number): string => Array.from({ length: random(n) + 1 }, () => pieces[random(pieces.length)]).join('');
    let tables = 0;
    for (let k = 0; k < 20000; k++) {
      const header = some(8);
      const delimiter = Array.from({ length: random(4) + 1 }, () => ['-', '---', ':--', '--:', ':-:'][random(5)]).join('|');
      const source = [header, random(2) ? `|${delimiter}|` : delimiter, `${some(8)}|`, `|${some(12)}`].join('\n');
      const plan = planTables(source, [], [{ line: 0, character: 0 }]);
      if (plan === null) continue;
      tables++;
      const lines = source.split('\n');
      for (const edit of plan.edits) lines[edit.start.line] = edit.text;
      const formatted = lines.join('\n');
      expect(parse(formatted), source).toEqual(parse(source));
      expect(planTables(formatted, [], [{ line: 0, character: 0 }])?.edits, source).toEqual([]);
      const letters = (text: string): string => text.replace(/[\s|:-]/g, '');
      expect(letters(formatted), source).toBe(letters(source));
    }
    expect(tables).toBeGreaterThan(1000);
  });
});

describe('insertTable', () => {
  it('reads a size, within bounds', () => {
    expect(parseTableSize('3 x 2')).toEqual({ columns: 3, rows: 2 });
    expect(parseTableSize('4×1')).toEqual({ columns: 4, rows: 1 });
    for (const bad of ['', '3', '0 x 2', '21 x 1', '2 x 101', 'a x b']) expect(parseTableSize(bad), bad).toBeNull();
  });

  it('goes below the paragraph, apart from what is around it, with the caret in the header', async () => {
    stubbed.input = '2 x 1';
    const table = '| ‸Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |';
    expect(await run(insertTable, 'one‸\ntwo\nnext para\n\nend')).toBe(`one\ntwo\nnext para\n\n${table}\n\nend`);
    expect(await run(insertTable, 'one\n‸\ntwo')).toBe(`one\n\n${table}\n\ntwo`);
    expect(await run(insertTable, '‸')).toBe(table);
    expect(await run(insertTable, '# Title‸\ntext')).toBe(`# Title\n\n${table}\n\ntext`);
    expect(await run(insertTable, 'a‸\r\nb')).toBe(`a\r\nb\r\n\r\n${table.replaceAll('\n', '\r\n')}`);
  });

  it('does nothing when the question is dismissed', async () => {
    expect(await run(insertTable, 'a‸')).toBe('a‸');
    expect(informed).toEqual([]);
  });
});

describe('insertNote and insertDiagram', () => {
  it('put a note where md hides it, never in the paragraph or over the selection', async () => {
    expect(await run(insertNote, 'Some ⟦text⟧ here')).toBe('Some text here\n\n<!-- note: ‸ -->');
    expect(await run(insertNote, '- a‸\n- b\n\nend')).toBe('- a\n- b\n\n<!-- note: ‸ -->\n\nend');
  });

  it('has a starter for each diagram that md reads as that diagram', async () => {
    for (const { label } of DIAGRAMS) {
      stubbed.pick = label;
      const [first, block] = parse((await run(insertDiagram, 'text‸')).replace('‸', ''));
      expect(first).toEqual({ kind: 'paragraph', text: 'text' });
      expect(block, label).toMatchObject({ kind: 'codeBlock', language: label === 'Graphviz' ? 'dot' : label.toLowerCase() });
    }
    stubbed.pick = 'Mermaid';
    expect(await run(insertDiagram, '‸')).toBe('```mermaid\n‸graph TD\n    A[Start] --> B[End]\n```');
  });

  it('refuse in code, in front matter and inside a comment', async () => {
    stubbed.pick = 'Plot';
    for (const command of [insertNote, insertDiagram]) {
      await refuses(command, '```\ncode‸\n```');
      await refuses(command, '---\ntitle: A‸\n---');
      await refuses(command, '<!-- one\n‸\ntwo -->');
      await refuses(command, '<!-- never closed‸');
    }
  });
});

describe('insertFootnote', () => {
  it('cites at the caret and defines at the end, without moving the sentence', async () => {
    expect(await run(insertFootnote, 'Hello‸ world.\n\nMore.\n')).toBe('Hello[^1] world.\n\nMore.\n\n[^1]: ‸\n');
    expect(await run(insertFootnote, 'Hello‸')).toBe('Hello[^1]\n\n[^1]: ‸');
    expect(await run(insertFootnote, 'a\n\n‸')).toBe('a\n\n[^1]\n\n[^1]: ‸');
    expect(await run(insertFootnote, 'a‸\r\n\r\nb')).toBe('a[^1]\r\n\r\nb\r\n\r\n[^1]: ‸');
  });

  it('keeps the selection’s text, and joins the notes already there', async () => {
    expect(await run(insertFootnote, 'a ⟦word⟧ b[^1]\n\n[^1]: one')).toBe('a word[^2] b[^1]\n\n[^1]: one\n[^2]: ‸');
  });

  it('takes the lowest number nothing uses, cited or defined', () => {
    expect(nextFootnoteId('[^1] [^3] [^x]')).toBe('2');
  });

  it('refuses in code, in front matter, in a comment, and where it would break a block', async () => {
    await refuses(insertFootnote, '```\na‸\n```');
    await refuses(insertFootnote, '---\ntitle: A‸\n---\n\ntext');
    await refuses(insertFootnote, '<!-- note: a‸ -->\n\ntext');
    await refuses(insertFootnote, '<!-- a‸ -->\n\ntext');
    await refuses(insertFootnote, '‸- item');
    await refuses(insertFootnote, 'a‸\n\n```\nnever closed');
  });
});

describe('pasteUrl', () => {
  it('links every selection, and gives a caret an empty label', async () => {
    stubbed.clipboard = ' https://nettrash.me\n';
    expect(await run(pasteUrl, '⟦one⟧ and ⟦ two ⟧, ‸')).toBe(
      '[one](https://nettrash.me)‸ and  [two](https://nettrash.me)‸ , [‸](https://nettrash.me)',
    );
  });

  it('encodes what would end the address early, so md draws the link', async () => {
    stubbed.clipboard = 'https://en.wikipedia.org/wiki/Foo_(bar)';
    const linked = (await run(pasteUrl, '⟦Foo⟧')).replace('‸', '');
    expect(linked).toBe('[Foo](https://en.wikipedia.org/wiki/Foo_%28bar%29)');
    expect(inline(linked)).toContain('href="https://en.wikipedia.org/wiki/Foo_%28bar%29"');
  });

  it('refuses anything but a web or mail address', async () => {
    for (const text of ['', 'words', 'javascript:alert(1)', 'https://a b', 'file:///etc']) {
      stubbed.clipboard = text;
      await refuses(pasteUrl, '⟦one⟧');
    }
  });

  it('refuses in code, and over what cannot be a label', async () => {
    stubbed.clipboard = 'https://nettrash.me';
    await refuses(pasteUrl, '```\n⟦one⟧\n```');
    await refuses(pasteUrl, '⟦a [b] c⟧');
    await refuses(pasteUrl, '⟦a\n\nb⟧');
  });
});
