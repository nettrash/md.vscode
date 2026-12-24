//
//  statistics.ts
//  md.vscode — what a document is made of, as pure functions.
//
//  VS Code only; the apps have no equivalent. Nothing here reads Markdown for
//  itself. Words, characters and reading time are `count.ts`, so they are the
//  status bar's numbers. Blocks are the parser's, walked into quotes the way
//  the renderer walks them. And what a reader sees is taken from the rendered
//  page, which is the one place that knows for certain that a private note, the
//  front matter and a link's address are not on it.
//

import { diagrams } from '../export/svg';
import { rawDiagramKind, renderBody } from '../render/html';
import { parse } from '../render/parser';
import type { Block } from '../render/types';
import { countCharacters, countWords, readingMinutes } from './count';

export interface Statistics {
  /** Of the whole source, as the status bar counts them. */
  words: number;
  characters: number;
  /** Of what a reader sees. */
  pageWords: number;
  noteWords: number;
  headings: number;
  paragraphs: number;
  tables: number;
  /** Fenced blocks that are not diagrams. */
  codeBlocks: number;
  diagrams: number;
  tasksDone: number;
  tasksOpen: number;
  footnotes: number;
  notes: number;
  links: number;
  images: number;
}

const NOTHING: Statistics = {
  words: 0, characters: 0, pageWords: 0, noteWords: 0, headings: 0, paragraphs: 0, tables: 0, codeBlocks: 0,
  diagrams: 0, tasksDone: 0, tasksOpen: 0, footnotes: 0, notes: 0, links: 0, images: 0,
};

/** The page without what is drawn rather than read, and without the numbers md adds itself. */
const NOT_PROSE = [
  /<pre class="mermaid">[\s\S]*?<\/pre>/g,
  /<div class="(?:plantuml|graphviz|plot|md-mathd)"[^>]*>[\s\S]*?<\/div>/g,
  /<span class="md-(?:mathi|mathd|marker)">[\s\S]*?<\/span>/g,
  /<sup class="md-fnref"[^>]*>[\s\S]*?<\/sup>/g,
  /<a class="md-fnback"[^>]*>[\s\S]*?<\/a>/g,
];
/** Tags inside a word leave it one word; any other tag ends it. */
const INLINE_TAG = /<\/?(?:strong|em|del|code|a|span)(?:\s(?:"[^"]*"|[^">])*)?>/g;
const TAG = /<(?:"[^"]*"|[^">])*>/g;

export function documentStatistics(source: string): Statistics {
  const result: Statistics = { ...NOTHING, words: countWords(source), characters: countCharacters(source) };

  const walk = (blocks: readonly Block[]): void => {
    for (const block of blocks) {
      switch (block.kind) {
        case 'heading': result.headings++; break;
        case 'paragraph': result.paragraphs++; break;
        case 'table': result.tables++; break;
        case 'codeBlock': result.codeBlocks++; break;
        case 'footnoteDefinition': result.footnotes++; break;
        case 'quote': walk(block.blocks); break;
        case 'note':
          result.notes++;
          result.noteWords += countWords(block.text);
          break;
        case 'list':
          for (const item of block.items) {
            if (item.task === true) result.tasksDone++;
            else if (item.task === false) result.tasksOpen++;
          }
      }
    }
  };
  result.diagrams = diagrams(source).length;
  // A file that is one bare diagram is drawn as that, not read as Markdown.
  if (rawDiagramKind(source) === null) {
    walk(parse(source));
    result.codeBlocks -= result.diagrams;
  }

  let page = renderBody(source, { title: '', dark: false }).html;
  for (const pattern of NOT_PROSE) page = page.replace(pattern, ' ');
  result.links = page.split('<a href="').length - 1;
  result.images = page.split('<img ').length - 1;
  const text = page
    .replace(INLINE_TAG, '')
    .replace(TAG, ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
  result.pageWords = countWords(text);
  return result;
}

export function addStatistics(a: Statistics, b: Statistics): Statistics {
  const sum = { ...a };
  for (const key of Object.keys(sum) as (keyof Statistics)[]) sum[key] += b[key];
  return sum;
}

export const noStatistics = (): Statistics => ({ ...NOTHING });

export interface StatisticsRow {
  readonly label: string;
  readonly value: string;
}
export interface StatisticsSection {
  readonly title: string;
  readonly rows: readonly StatisticsRow[];
}

/** The rows of the list, grouped; the selection comes first when there is one. */
export function statisticsSections(
  statistics: Statistics,
  selection?: { words: number; characters: number },
): StatisticsSection[] {
  const n = (value: number): string => value.toLocaleString();
  const count = (label: string, value: number): StatisticsRow => ({ label, value: n(value) });
  const minutes = readingMinutes(statistics.words);
  const sections: StatisticsSection[] = [
    {
      title: 'Text',
      rows: [
        count('Words', statistics.words),
        count('Characters', statistics.characters),
        { label: 'Reading time', value: `about ${n(minutes)} minute${minutes === 1 ? '' : 's'}` },
        { label: 'Words on the page', value: `${n(statistics.pageWords)} — without front matter, notes, link addresses, math and diagrams` },
        count('Words in private notes', statistics.noteWords),
      ],
    },
    {
      title: 'Contents',
      rows: [
        count('Headings', statistics.headings),
        count('Paragraphs', statistics.paragraphs),
        count('Tables', statistics.tables),
        count('Code blocks', statistics.codeBlocks),
        count('Diagrams', statistics.diagrams),
        count('Links', statistics.links),
        count('Images', statistics.images),
        count('Footnotes', statistics.footnotes),
        count('Private notes', statistics.notes),
      ],
    },
    { title: 'Tasks', rows: [count('Completed', statistics.tasksDone), count('Outstanding', statistics.tasksOpen)] },
  ];
  if (selection !== undefined) {
    sections.unshift({
      title: 'Selection',
      rows: [
        { label: 'Selected words', value: `${n(selection.words)} of ${n(statistics.words)}` },
        { label: 'Selected characters', value: `${n(selection.characters)} of ${n(statistics.characters)}` },
      ],
    });
  }
  return sections;
}
