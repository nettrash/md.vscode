//
//  rendering.test.ts
//  md.vscode — the warnings for what cannot be drawn: what is said, and where.
//

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { warmUp } from '../src/engines/graphviz';
import { setRichRoot } from '../src/engines/paths';
import { renderingFindings } from '../src/lint/rendering';
import { warningsFor } from '../src/lint/renderingDiagnostics';
import { parse, placedLeaves } from '../src/render/parser';
import type { Block } from '../src/render/types';
import { stub } from './vscode-stub';

const ON = { math: true, graphviz: true, plot: true };

beforeAll(async () => {
  setRichRoot(path.join(__dirname, '..'));
  await warmUp();
});
beforeEach(() => stub());

/** Each finding as `code: the text underlined: message`. */
function underlined(source: string, engines = ON): string[] {
  const lines = source.split(/\r\n|\n/);
  return renderingFindings(source, engines).map((f) => {
    const text = lines.slice(f.line, f.endLine + 1);
    text[text.length - 1] = text[text.length - 1].slice(0, f.endColumn);
    text[0] = text[0].slice(f.column);
    return `${f.code} | ${text.join('\n')} | ${f.message}`;
  });
}

const fixtures = ['examples', 'testdata'].flatMap((folder) => {
  const directory = path.join(__dirname, 'fixtures', folder);
  return readdirSync(directory)
    .filter((name) => name.endsWith('.md'))
    .map((name) => [`${folder}/${name}`, readFileSync(path.join(directory, name), 'utf8')] as const);
});

describe('placedLeaves', () => {
  it.each(fixtures)('has the parser’s blocks of %s, each on its own lines', (_name, source) => {
    const flat = (blocks: readonly Block[]): Block[] => blocks.flatMap((b) => (b.kind === 'quote' ? flat(b.blocks) : [b]));
    const leaves = placedLeaves(source);
    expect(leaves.map((leaf) => leaf.block)).toEqual(flat(parse(source)));
    const original = source.split(/\r\n|\r|\n/);
    for (const { lines } of leaves) for (const at of lines) expect(original[at.line].slice(at.column)).toBe(at.text);
  });
});

describe('formulas', () => {
  it('underlines what KaTeX objects to', () => {
    expect(underlined('ok $x^2$ and $a + \\foo$.')).toEqual(['math | \\foo | KaTeX: Undefined control sequence: \\foo']);
    expect(underlined('\\(x_1_2\\) and\n$$\ny = \\bad\n= 1\n$$')).toEqual([
      'math | _ | KaTeX: Double subscript',
      'math | \\bad | KaTeX: Undefined control sequence: \\bad',
    ]);
  });

  it('underlines the whole formula when the fault is not one place in it', () => {
    expect(underlined('a $\\frac{1$ b')).toEqual([expect.stringContaining('math | $\\frac{1$ | KaTeX: Unexpected end of input')]);
    expect(underlined('a $\\ce{H2O$ b')).toEqual([expect.stringContaining('math | $\\ce{H2O$ |')]);
  });

  it('finds it in any block, however it is wrapped or quoted', () => {
    for (const source of [
      '# T $\\bad$', '- a\n- b $\\bad$', '| $x$ | $\\bad$ |\n|---|---|', '> > q $\\bad$', '[^1]: f $\\bad$', '- [ ] w\n  $\\bad$',
      '> - q\n>   $\\bad$', '```math\nx\n\\bad\n```', 'a\r\n\r\nb $\\bad$\r\n',
    ]) {
      const [only, ...rest] = underlined(source);
      expect(rest, source).toEqual([]);
      expect(only, source).toContain('\\bad');
      expect(only.split(' | ')[1], source).toBe('\\bad');
    }
    expect(underlined('- a $\\bad +\n  1$')).toEqual([expect.stringContaining('math | $\\bad +\n  1$ |')]);
    expect(underlined('| $\\bad \\| x$ |\n|---|')).toEqual([expect.stringContaining('math | $\\bad \\| x$ |')]);
  });

  it('takes the formula and not an example of it', () => {
    const source = '`$\\bad$` then $\\bad$, `$$`';
    expect(renderingFindings(source, ON)).toMatchObject([{ line: 0, column: 15, endColumn: 19 }]);
    expect(underlined('$5 and $10 and \\bad\n\n```\n$\\bad$\n```\n\n<!-- $\\bad$ -->\n\n---')).toEqual([]);
    expect(renderingFindings('$\\bad$ $\\bad$', ON).map((f) => f.column)).toEqual([1, 8]);
  });
});

describe('diagrams', () => {
  it('underlines the line Graphviz stopped at', () => {
    expect(underlined('```dot\ndigraph {\n  a -> -> b\n}\n```')).toEqual(["graphviz | a -> -> b | Graphviz: syntax error near '->'"]);
    expect(underlined('> ```neato\n> graph { a -> b }\n> ```')).toEqual(["graphviz | graph { a -> b } | Graphviz: syntax error near '->'"]);
    expect(underlined('```dot\n/* open\n```')).toEqual(['graphviz | ```dot | Graphviz: there is no complete graph here']);
  });

  it('underlines the plot directive or series at fault', () => {
    expect(underlined('```plot\n# c\nx: 0..5\n  grid: maybe\nsin(x)\n```')).toEqual(["plot | grid: maybe | Plot: grid must be 'on' or 'off'"]);
    expect(underlined('```plot\nx: 0..5\nnope(x)\n```')).toEqual(["plot | nope(x) | Plot: unknown function 'nope'"]);
  });

  it('says nothing about an empty fence, another language, or a shape Graphviz only grumbles at', () => {
    expect(underlined('```dot\n```\n\n```plot\n\n```\n\n```mermaid\ngraph ->\n```\n\n```js\n$\\bad$\n```\n\n```dot\ndigraph{a [shape=nope]}\n```')).toEqual([]);
  });
});

describe('the settings', () => {
  const source = '$\\bad$\n\n```dot\nx\n```\n\n```plot\nnope(x)\n```';
  const document = (text = source, version = 1) =>
    ({ uri: { toString: () => 'x' }, languageId: 'markdown', version, isClosed: false, getText: () => text }) as unknown as vscode.TextDocument;
  const codes = async (): Promise<unknown[]> => ((await warningsFor(document())) ?? []).map((d) => d.code);

  it('checks only the engines that are on', async () => {
    expect(await codes()).toEqual(['math', 'graphviz', 'plot']);
    stub({ 'math.enabled': false, 'diagrams.plot': false });
    expect(await codes()).toEqual(['graphviz']);
    stub({ 'diagrams.graphviz': false });
    expect(await codes()).toEqual(['math', 'plot']);
    stub({ 'lint.rendering': false });
    expect(await codes()).toEqual([]);
  });

  it('warns, and has nothing left to say once the source is fixed', async () => {
    const [first] = (await warningsFor(document())) ?? [];
    expect([first.severity, first.source]).toEqual([1, 'md']);
    expect(await warningsFor(document('$x$'))).toEqual([]);
  });
});

describe('the bundled documents', () => {
  it.each(fixtures.filter(([name]) => name.startsWith('examples')))('%s has nothing wrong with it', (_name, source) => {
    expect(underlined(source)).toEqual([]);
  });
});
