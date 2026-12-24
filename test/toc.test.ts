//
//  toc.test.ts
//  md.vscode — the table of contents, and that every link in it lands.
//

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';
import * as vscode from 'vscode';

import { updateToc } from '../src/editing/commands';
import { planToc, tocLines, type TocOptions } from '../src/editing/toc';
import { renderBody as renderWith } from '../src/render/html';
import { open } from './fake-editor';
import { stub } from './vscode-stub';

const informed = (vscode.window as unknown as { informed: string[] }).informed;
const ALL: TocOptions = { maxLevel: 6, style: 'bulleted' };

beforeEach(() => {
  informed.length = 0;
  stub();
});

/** The page's body, the part every export but LaTeX is made from. */
const renderBody = (source: string): string => renderWith(source, { title: 't', dark: false }).html;

const run = async (source: string): Promise<string> => {
  const { editor, show } = open(source);
  await updateToc(editor);
  return show();
};

const updated = async (source: string): Promise<string> => (await run(source)).replace('‸', '');

const fixtures = ['examples', 'testdata'].flatMap((folder) => {
  const directory = path.join(__dirname, 'fixtures', folder);
  return readdirSync(directory)
    .filter((name) => name.endsWith('.md'))
    .map((name) => [`${folder}/${name}`, readFileSync(path.join(directory, name), 'utf8')] as const);
});

const headingIds = (html: string): string[] => [...html.matchAll(/<h[1-6] id="([^"]*)"/g)].map((m) => m[1]);
const targets = (lines: readonly string[]): string[] => lines.map((line) => /\]\(#([^)]*)\)$/.exec(line)?.[1] ?? line);

describe('tocLines', () => {
  it('nests by level, and numbers repeated headings as the page does', () => {
    expect(tocLines('# A\n\n## B\n\n### C\n\n## B\n\n# Café Ünï\n\n# 日本', ALL)).toEqual([
      '- [A](#a)', '  - [B](#b)', '    - [C](#c)', '  - [B](#b-1)', '- [Café Ünï](#café-ünï)', '- [日本](#日本)',
    ]);
  });

  it('numbers each level on its own, indented under the parent’s text', () => {
    const ten = Array.from({ length: 10 }, (_, k) => `# H${k + 1}`).join('\n\n');
    expect(tocLines(`# A\n\n## B\n\n## C\n\n# D\n\n## E`, { maxLevel: 6, style: 'ordered' })).toEqual([
      '1. [A](#a)', '   1. [B](#b)', '   2. [C](#c)', '2. [D](#d)', '   1. [E](#e)',
    ]);
    expect(tocLines(`${ten}\n\n## Last`, { maxLevel: 6, style: 'ordered' }).at(-1)).toBe('    1. [Last](#last)');
  });

  it('steps in once for a skipped level, and starts wherever the document does', () => {
    expect(tocLines('### A\n\n# B\n\n#### C\n\n## D', ALL)).toEqual(['- [A](#a)', '- [B](#b)', '  - [C](#c)', '  - [D](#d)']);
  });

  it('leaves out what is too deep without disturbing the anchors after it', () => {
    expect(tocLines('# A\n\n### A\n\n## A', { maxLevel: 2, style: 'bulleted' })).toEqual(['- [A](#a)', '  - [A](#a-2)']);
  });

  it('writes a label md draws as one link, whatever the heading holds', () => {
    const headings = [
      'See [docs](https://e.com "t") now', 'a [b] c', '`x[0]` and **bold**', '$a[0]$ math', '![pic](p.png) shot', 'Noted[^1]',
      '<b> & "q"', 'odd ` tick ]', '[', '***', 'cost $5 [and] $10', '`[a](b)`', '[^1]',
    ];
    for (const heading of headings) {
      const [line] = tocLines(`# ${heading}`, ALL);
      const html = renderBody(`${line}\n\n# ${heading}`);
      const [id] = headingIds(html);
      expect(html.split(`href="#${id}"`).length - 1, `${heading} → ${line}`).toBe(1);
    }
    expect(tocLines('# See [docs](https://e.com) for `x[0]` [now]', ALL)).toEqual(['- [See docs for `x[0]` (now)](#see-docshttpsecom-for-x0-now)']);
  });

  it.each(fixtures)('links to every heading the page of %s has, in order', (_name, source) => {
    const html = renderBody(source);
    const filled = [...html.matchAll(/<h[1-6] id="([^"]*)">(?!<\/h)/g)].map((m) => m[1]);
    expect(targets(tocLines(source, ALL))).toEqual(filled);
  });
});

describe('Insert or Update Table of Contents', () => {
  const TOC = '<!-- md-toc -->\n\n- [One](#one)\n  - [Two](#two)\n\n<!-- /md-toc -->';

  it('inserts below the caret’s block and leaves the caret there', async () => {
    expect(await run('# One‸\n\nText.\n\n## Two\n')).toBe(`# One‸\n\n${TOC}\n\nText.\n\n## Two\n`);
    expect(await run('# One\n\na‸\nb\n\n## Two')).toBe(`# One\n\na‸\nb\n\n${TOC}\n\n## Two`);
    expect(await run('# One\r\n‸\r\n## Two')).toBe(`# One\n‸\n${TOC}\n\n## Two`.replaceAll('\n', '\r\n'));
  });

  it('updates between the markers only, wherever the caret is', async () => {
    const { editor, show } = open(`# One\n\n${TOC}\n\nText  \n\n<!-- mine -->\n\n## Two\n\n## Three‸\n`);
    await updateToc(editor);
    // VS Code moves the caret with the text; this editor does not.
    expect(show().replace('‸', '')).toBe(`# One\n\n${TOC.replace('(#two)', '(#two)\n  - [Three](#three)')}\n\nText  \n\n<!-- mine -->\n\n## Two\n\n## Three\n`);
  });

  it('makes no edit the second time, and says so', async () => {
    for (const source of ['# One‸\n\n## Two', '# One‸\r\n\r\n## Two']) {
      const { editor, edits } = open(source);
      await updateToc(editor);
      await updateToc(editor);
      expect(edits()).toBe(1);
      expect(informed.pop()).toContain('up to date');
    }
  });

  it('fills empty markers, and keeps their indentation', async () => {
    expect(await updated('  <!-- md-toc -->\n  <!-- /md-toc -->\n\n# A‸')).toBe('  <!-- md-toc -->\n\n  - [A](#a)\n\n  <!-- /md-toc -->\n\n# A');
  });

  it('does not list a heading it is about to replace', async () => {
    expect(await updated('<!-- md-toc -->\n# A\n<!-- /md-toc -->\n\n# A‸')).toBe('<!-- md-toc -->\n\n- [A](#a)\n\n<!-- /md-toc -->\n\n# A');
  });

  it('takes markers inside a fence for the example they are', async () => {
    const fenced = '```\n<!-- md-toc -->\n```\n\n# One\n\n## Two‸';
    expect(await run(fenced)).toBe(`${fenced}\n\n${TOC}`);
  });

  it('says why when it writes nothing', async () => {
    for (const [source, message] of [
      ['text‸', 'no headings'],
      ['##### Deep‸', 'level 3'],
      ['# A‸\n\n<!-- md-toc -->\n\n- mine', 'missing'],
      ['# A‸\n\n<!-- /md-toc -->\n\n<!-- md-toc -->', 'missing'],
      ['# A\n\n```\ncode‸\n```', 'cannot be inserted'],
    ]) {
      expect(await run(source)).toBe(source);
      expect(informed.splice(0)).toEqual([expect.stringContaining(message)]);
    }
  });

  it('reads its settings, and a value out of range is the default', async () => {
    stub({ 'toc.maxLevel': 1, 'toc.style': 'ordered' });
    expect(await run('# A‸\n\n## B')).toContain('\n1. [A](#a)\n\n<!--');
    stub({ 'toc.maxLevel': 99, 'toc.style': 'other' });
    expect(await run('# A‸\n\n### B\n\n#### C')).toContain('\n- [A](#a)\n  - [B](#b)\n\n<!--');
  });

  it('leaves the page’s anchors as they were, and its own markers off it', () => {
    for (const [name, source] of fixtures) {
      const plan = planToc(source, { line: source.split('\n').length - 1, character: 0 }, ALL);
      if (plan.kind !== 'insert') continue;
      const [edit] = plan.edits;
      const lines = source.split('\n');
      lines[edit.start.line] = lines[edit.start.line].slice(0, edit.start.character) + edit.text + lines[edit.start.line].slice(edit.end.character);
      const html = renderBody(lines.join('\n'));
      expect(headingIds(html), name).toEqual(headingIds(renderBody(source)));
      expect(html, name).not.toContain('md-toc');
    }
  });
});
