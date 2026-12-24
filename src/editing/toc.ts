//
//  toc.ts
//  md.vscode — Insert or Update Table of Contents, as pure functions.
//
//  The headings are the renderer's: the top-level heading blocks, slugged in
//  document order, exactly as `renderBody` gives them their ids. `outline()`
//  is close but not the same (it documents two shapes it lists and the page
//  does not have), and one phantom entry would put every later link out.
//

import { codeLines, parseWithLines, slug } from '../render/parser';
import { inline } from '../render/inline';
import { planBlock } from './insert';
import { LfText, type Place, type Replacement } from './plan';

export type TocStyle = 'bulleted' | 'ordered';

export interface TocOptions {
  /** The deepest heading level listed, 1 to 6. */
  readonly maxLevel: number;
  readonly style: TocStyle;
}

const OPEN = '<!-- md-toc -->';
const CLOSE = '<!-- /md-toc -->';
const MARKER = /^ {0,3}<!--\s*(\/?)md-toc\s*-->\s*$/;

/** Code spans and math, whose brackets the inline pass has already put out of reach. */
const PROTECTED = /(`[^`]+`|\$\$.+?\$\$|\$[^$]+\$)/;

/**
 * A heading's text as a link label: its links and images become their own
 * words, its footnote citations go. A label cannot hold a `]`, so any bracket
 * left becomes a parenthesis; if md would still not draw the one link, the
 * whole label goes in as bare words.
 */
function link(text: string, anchor: string): string {
  const label = text
    .split(PROTECTED)
    .map((part, k) =>
      k % 2 === 1
        ? part
        : part
            .replace(/\[\^[A-Za-z0-9_-]+\]/g, '')
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replaceAll('[', '(')
            .replaceAll(']', ')'),
    )
    .join('')
    .trim();
  const drawn = (candidate: string): boolean => {
    const html = inline(candidate);
    return html.startsWith(`<a href="#${anchor}">`) && html.endsWith('</a>') && html.indexOf('</a>') === html.length - 4;
  };
  const whole = `[${label}](#${anchor})`;
  if (drawn(whole)) return whole;
  const bare = text.replace(/[^\p{L}\p{M}\p{N}\s-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return `[${bare === '' ? anchor : bare}](#${anchor})`;
}

/** The entries for every heading of `source` down to the deepest level asked for. */
export function tocLines(source: string, { maxLevel, style }: TocOptions): string[] {
  const used = new Map<string, number>();
  const lines: string[] = [];
  // The entries the next one could go under: their levels, where a child of
  // each starts, and how many children each has had.
  const parents: { level: number; childIndent: number }[] = [];
  const counts = [0];
  for (const { block } of parseWithLines(source)) {
    if (block.kind !== 'heading') continue;
    // Slugged even when it is not listed: it takes its number all the same.
    const anchor = slug(block.text, used);
    if (block.level > maxLevel || block.text === '') continue;
    while (parents.length > 0 && parents[parents.length - 1].level >= block.level) parents.pop();
    // A skipped level is one step in, not two.
    const depth = parents.length;
    counts.length = Math.min(counts.length, depth + 1);
    counts[depth] = (counts[depth] ?? 0) + 1;
    const indent = parents.at(-1)?.childIndent ?? 0;
    // A child starts under its parent's text, which is what makes it a child
    // on GitHub too.
    const marker = style === 'ordered' ? `${counts[depth]}. ` : '- ';
    lines.push(' '.repeat(indent) + marker + link(block.text, anchor));
    parents.push({ level: block.level, childIndent: indent + marker.length });
  }
  return lines;
}

export type TocPlan =
  | { readonly kind: 'insert' | 'update'; readonly edits: readonly Replacement[] }
  /** Nothing to list. */
  | { readonly kind: 'empty' }
  /** A marker without its other half. */
  | { readonly kind: 'unpaired' }
  /** No place for it at the caret. */
  | { readonly kind: 'refused' };

/** Bring every marked table of contents up to date, or put a new one at `caret`. */
export function planToc(source: string, caret: Place, options: TocOptions): TocPlan {
  const { lines } = new LfText(source);
  const code = codeLines(source);
  const markers = lines.flatMap((text, line) => {
    const match = code.has(line) ? null : MARKER.exec(text);
    return match === null ? [] : [{ line, closes: match[1] === '/' }];
  });
  if (markers.length % 2 === 1 || markers.some((marker, k) => marker.closes !== (k % 2 === 1))) return { kind: 'unpaired' };
  const regions = markers.flatMap((marker, k) => (marker.closes ? [] : [{ open: marker.line, close: markers[k + 1].line }]));

  // What is between the markers is about to be replaced, so a heading in there
  // is not listed.
  const outside = lines.map((text, line) => (regions.some((r) => line > r.open && line < r.close) ? '' : text)).join('\n');
  const entries = tocLines(outside, options);
  if (entries.length === 0) return { kind: 'empty' };

  if (regions.length > 0) {
    const edits = regions.flatMap(({ open, close }): Replacement[] => {
      const indent = /^ */.exec(lines[open])?.[0] ?? '';
      const text = ['', ...entries.map((entry) => indent + entry), ''].join('\n');
      if (lines.slice(open + 1, close).join('\n') === text) return [];
      // From the end of one marker to the start of the other.
      return [{ start: { line: open, character: lines[open].length }, end: { line: close, character: 0 }, text: `\n${text}\n` }];
    });
    return { kind: 'update', edits };
  }

  const block = [OPEN, '', ...entries, '', CLOSE].join('\n');
  // The list is the block md reads; it starts two lines below its marker.
  const plan = planBlock(source, caret, block, 'list', 2);
  if (plan === null) return { kind: 'refused' };
  return { kind: 'insert', edits: [{ ...plan.room, text: plan.above + block + plan.below }] };
}
