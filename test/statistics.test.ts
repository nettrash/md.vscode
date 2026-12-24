//
//  statistics.test.ts
//  md.vscode — Document Statistics against the parser, the page and the status bar.
//

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { countFiles } from '../src/status/commands';
import { countCharacters, countWords, selectionCount } from '../src/status/count';
import { addStatistics, documentStatistics, noStatistics, statisticsSections } from '../src/status/statistics';

const of = documentStatistics;

describe('documentStatistics', () => {
  it('counts blocks as the parser has them, into quotes', () => {
    const source = [
      '---', 'title: Not On Page', '---', '# One', '', 'Two\n---', '', 'A paragraph.', '',
      '> # Quoted', '>', '> - [x] in quote', '> > deep', '> ```dot', '> graph{}', '> ```', '',
      '- [ ] a', '- [x] b', '- c', '', '| a |', '|---|', '| b |', '',
      '```md', '# not a heading', '- [ ] not a task', '<!-- note: not a note -->', '```', '',
      '```mermaid', 'graph TD', '```', '', 'Cite[^1].', '', '[^1]: Foot', '',
      '<!-- note: two words -->', '', '> <!-- note: quoted -->', '', '<!-- plain comment -->',
    ].join('\n');
    expect(of(source)).toMatchObject({
      headings: 3, paragraphs: 3, tables: 1, codeBlocks: 1, diagrams: 2, tasksDone: 2, tasksOpen: 1, footnotes: 1, notes: 2, noteWords: 3,
    });
  });

  it('tells the page from what is not on it', () => {
    const page = (source: string): number => of(source).pageWords;
    expect(page('---\ntitle: x\n---\none two')).toBe(2);
    expect(page('one\n\n<!-- note: two three -->\n\n<!-- four -->')).toBe(1);
    expect(page('[one two](https://example.com/three "four")')).toBe(2);
    expect(page('**bo**ld and `code`\nnext')).toBe(4);
    expect(page('1. one\n2. two')).toBe(2);
    expect(page('| one | two |\n|---|---|\n| three | |')).toBe(3);
    expect(page('sum $a + b$ is\n\n$$x$$\n\n```math\ny\n```')).toBe(2);
    expect(page('```mermaid\ngraph TD\n```\n\n```plot\nbar\n"a", 1\n```\n\n```js\nlet x\n```')).toBe(2);
    expect(page('cited[^a]\n\n[^a]: foot note')).toBe(3);
    expect(page('a < b & "c"')).toBe(3);
  });

  it('counts links and images the page draws, not footnotes or examples', () => {
    expect(of('[a](b) ![c](d) `[e](f)` x[^1]\n\n| [g](h) |\n|---|\n\n[^1]: see [i](j)\n\n```\n[k](l)\n```')).toMatchObject({ links: 3, images: 1 });
  });

  it('takes a bare diagram for the one diagram it is', () => {
    expect(of('@startuml\nA -> B\n@enduml')).toMatchObject({ diagrams: 1, paragraphs: 0, codeBlocks: 0, pageWords: 0 });
    expect(of('')).toEqual(noStatistics());
  });

  const folder = path.join(__dirname, 'fixtures', 'examples');
  it.each(readdirSync(folder).filter((name) => name.endsWith('.md')))('%s has the status bar’s words and characters', (name) => {
    const source = readFileSync(path.join(folder, name), 'utf8');
    const result = of(source);
    expect([result.words, result.characters]).toEqual([countWords(source), countCharacters(source)]);
    expect(result.codeBlocks).toBeGreaterThanOrEqual(0);
    expect(result.pageWords).toBeGreaterThan(0);
  });
});

describe('statisticsSections', () => {
  it('puts the selection first, by the status bar’s own count', () => {
    const [selection, text] = statisticsSections(of('one two three'), selectionCount(['one', '', 'two']));
    expect(selection.rows.map((row) => row.value)).toEqual(['2 of 3', '6 of 13']);
    expect(text.rows[2].value).toBe('about 1 minute');
    expect(statisticsSections(of('one'), selectionCount(['']))[0].title).toBe('Text');
  });
});

describe('countFiles', () => {
  const uris = ['a', 'b', 'c'] as unknown as vscode.Uri[];

  it('adds the files up and says how many it could not', async () => {
    const texts: Record<string, string | null> = { a: '# A', b: null, c: 'two words' };
    const counted = await countFiles(uris, async (uri) => texts[uri as unknown as string], { isCancellationRequested: false });
    expect(counted).toEqual({ total: addStatistics(of('# A'), of('two words')), files: 2, skipped: 1 });
  });

  it('stops at the next file when cancelled, and lets other work run between files', async () => {
    const token = { isCancellationRequested: false };
    const read: string[] = [];
    setImmediate(() => setImmediate(() => (token.isCancellationRequested = true)));
    const many = Array.from({ length: 500 }, (_, k) => `${k}`) as unknown as vscode.Uri[];
    const counted = await countFiles(many, async (uri) => (read.push(uri as unknown as string), 'x'), token);
    expect(counted).toBeNull();
    expect(read.length).toBeLessThan(10);
  });
});
