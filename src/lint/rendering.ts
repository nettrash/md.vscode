//
//  rendering.ts
//  md.vscode — the formulas, Graphviz diagrams and plots md cannot draw, and
//  where in the document each one is.
//
//  The preview shows a broken diagram as its source and a broken formula in
//  red, and says nothing about why. The engines do say; this asks them.
//
//  Unlike the dialect lint these are mistakes, so they are warnings. And like
//  it, there is no second parser here: the blocks and their lines are the
//  parser's, a formula is whatever `inline()` turns into a math span, and only
//  then is it looked for in its own block's lines to be underlined.
//
//  VS Code only; the apps have no equivalent. Mermaid and PlantUML run in the
//  preview's page and not here, so nothing is said about them.
//

import { graphvizFault } from '../engines/graphviz';
import { mathFault } from '../engines/katex';
import { graphvizEngines, rawDiagramKind } from '../render/html';
import { inline } from '../render/inline';
import { placedLeaves, type SourceLine } from '../render/parser';
import { parsePlot, PlotError } from '../render/plot';
import type { Block } from '../render/types';

export interface RenderingFinding {
  readonly code: 'math' | 'graphviz' | 'plot';
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

/** The engines the reader has on: one that is off draws nothing, so nothing can fail. */
export interface RenderingEngines {
  readonly math: boolean;
  readonly graphviz: boolean;
  readonly plot: boolean;
}

const MATH_SPAN = /<span class="md-math([id])">([^<]*)<\/span>/g;

const unescapeHTML = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');

const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** The inline Markdown a block draws, piece by piece, in source order. */
function inlineTexts(block: Block): readonly string[] {
  switch (block.kind) {
    case 'heading':
    case 'paragraph':
    case 'footnoteDefinition':
      return [block.text];
    case 'list':
      return block.items.map((item) => item.text);
    case 'table':
      return [block.header, ...block.rows].flat();
    default:
      return [];
  }
}

/** Whether the document holds a diagram Graphviz would be asked to draw. */
export function needsGraphviz(source: string): boolean {
  return placedLeaves(source).some(
    ({ block }) => block.kind === 'codeBlock' && graphvizEngines[(block.language ?? '').toLowerCase()] !== undefined,
  );
}

/** Every failure in `source`. Graphviz is asked only once it is warm. */
export function renderingFindings(source: string, engines: RenderingEngines): RenderingFinding[] {
  // A document that is one bare diagram is not read as Markdown.
  if (rawDiagramKind(source) !== null) return [];
  const findings: RenderingFinding[] = [];

  /** A finding on one line of the document, from `from` to `to` in its text without its indentation. */
  const onLine = (code: RenderingFinding['code'], message: string, at: SourceLine): void => {
    const indent = at.text.length - at.text.trimStart().length;
    const column = at.column + indent;
    findings.push({ code, message, line: at.line, column, endLine: at.line, endColumn: Math.max(column + 1, at.column + at.text.trimEnd().length) });
  };

  for (const { block, lines } of placedLeaves(source)) {
    if (block.kind === 'codeBlock') {
      // An empty fence is one about to be filled in.
      if (block.code.trim() === '') continue;
      const lang = (block.language ?? '').toLowerCase();
      const engine = graphvizEngines[lang];
      /** The fence's own line `n`, from 0, or the opening line when there is no saying. */
      const codeLine = (n: number | null): SourceLine => (n === null ? undefined : lines[n + 1]) ?? lines[0];

      if (engine !== undefined) {
        const fault = engines.graphviz ? graphvizFault(block.code, engine) : null;
        if (fault !== null) onLine('graphviz', `Graphviz: ${fault.message}`, codeLine(fault.line));
      } else if (lang === 'plot') {
        if (!engines.plot) continue;
        try {
          parsePlot(block.code);
        } catch (error) {
          const line = error instanceof PlotError ? error.line : null;
          onLine('plot', `Plot: ${error instanceof Error ? error.message : String(error)}`, codeLine(line));
        }
      } else if (lang === 'math' || lang === 'latex' || lang === 'tex') {
        const fault = engines.math ? mathFault(block.code, true) : null;
        if (fault === null) continue;
        const line = fault.start === null ? null : block.code.slice(0, fault.start).split('\n').length - 1;
        onLine('math', `KaTeX: ${fault.message}`, codeLine(line));
      }
      continue;
    }
    if (engines.math) mathFindings(block, lines, findings);
  }
  return findings;
}

function mathFindings(block: Block, lines: readonly SourceLine[], findings: RenderingFinding[]): void {
  const texts = inlineTexts(block);
  if (!texts.some((text) => text.includes('$') || text.includes('\\'))) return;

  // The block's own lines, with code spans blanked so that a formula shown as
  // an example is not taken for the one that is drawn.
  const region = lines.map((line) => line.text).join('\n');
  const searchable = region.replace(/`[^`]+`/g, (span) => span.replace(/[^\n]/g, ' '));
  const place = (offset: number): { line: number; column: number } => {
    const before = region.slice(0, offset).split('\n');
    const at = lines[before.length - 1];
    return { line: at.line, column: at.column + before[before.length - 1].length };
  };

  let cursor = 0;
  for (const text of texts) {
    for (const match of inline(text).matchAll(MATH_SPAN)) {
      const tex = unescapeHTML(match[2]);
      // A code span inside a formula: the renderer leaves its own marks there.
      if (/[\u{E000}\u{E001}]/u.test(tex)) continue;
      const display = match[1] === 'd';
      // The parser joins a list item's wrapped lines with one space, and takes
      // the backslash off a pipe in a table cell.
      const pattern = tex
        .split(/\s+/)
        .map((word) => word.split('|').map(escapeRegExp).join('\\\\?\\|'))
        .join('\\s+');
      const [open, close] = display ? ['(?:\\$\\$|\\\\\\[)', '(?:\\$\\$|\\\\\\])'] : ['(?:\\$|\\\\\\()', '(?:\\$|\\\\\\))'];
      const finder = new RegExp(`(${open})(${pattern})${close}`, 'g');
      finder.lastIndex = cursor;
      const found = finder.exec(searchable);
      if (found !== null) cursor = found.index + found[0].length;

      const fault = mathFault(tex, display);
      if (fault === null) continue;
      let from = 0;
      let to = lines[0].text.trimEnd().length;
      if (found !== null) {
        from = found.index;
        to = cursor;
        if (fault.start !== null && found[2] === tex) {
          from += found[1].length + fault.start;
          to = from + fault.length;
        }
      }
      const start = place(from);
      const end = place(to);
      findings.push({ code: 'math', message: `KaTeX: ${fault.message}`, ...start, endLine: end.line, endColumn: end.column });
    }
  }
}
