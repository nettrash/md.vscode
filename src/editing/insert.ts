//
//  insert.ts
//  md.vscode — where a new block or a footnote goes.
//
//  Pure. Nothing here replaces text the author selected, and nothing goes into
//  the middle of a paragraph: a block takes the caret's line when that is
//  blank, and otherwise goes below the block the caret is in.
//
//  Every plan is checked by parsing the document as it would become. If the new
//  block would not be read as what it is, or any other block would read
//  differently (an unclosed fence, a blank line inside a comment), there is no
//  plan, and the command says so instead of writing.
//

import { codeLines, parseWithLines } from '../render/parser';
import type { Block } from '../render/types';
import { LfText, type Place, type Replacement } from './plan';

export interface BlockPlan {
  /** Makes room: afterwards line `line` is empty and the block goes there. */
  readonly room: Replacement;
  /** The two halves of that room: the line breaks before the block and after it. */
  readonly above: string;
  readonly below: string;
  readonly line: number;
}

/** A snippet as it reads before anyone types into it. */
export function plainText(snippet: string): string {
  return snippet.replace(/\$\{\d+:((?:\\.|[^}\\])*)\}|\$\{\d+\}|\$\d+/g, (_, text: string | undefined) => (text ?? '').replace(/\\(.)/g, '$1'));
}

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === '';

/** `offset` is how far into `block` the part md reads begins, past any plain comment. */
export function planBlock(source: string, caret: Place, block: string, kind: Block['kind'], offset = 0): BlockPlan | null {
  if (codeLines(source).has(caret.line)) return null;
  const { lines } = new LfText(source);
  const before = parseWithLines(source);

  let at = caret.line;
  const onBlank = isBlank(lines[at]);
  if (!onBlank) {
    at = (before.find((placed) => placed.line > caret.line)?.line ?? lines.length) - 1;
    while (isBlank(lines[at])) at--;
  }
  const above = onBlank ? (isBlank(lines[at - 1]) ? '' : '\n') : '\n\n';
  const below = isBlank(lines[at + 1]) ? '' : '\n';
  const line = at + above.length;

  const after = parseWithLines([...lines.slice(0, at), (onBlank ? '' : lines[at]) + above + block + below, ...lines.slice(at + 1)].join('\n'));
  const index = after.findIndex((placed) => placed.line === line + offset);
  if (index < 0 || after[index].block.kind !== kind) return null;
  const others = after.filter((_, k) => k !== index).map((placed) => placed.block);
  if (JSON.stringify(others) !== JSON.stringify(before.map((placed) => placed.block))) return null;

  const end = { line: at, character: lines[at].length };
  return { room: { start: onBlank ? { line: at, character: 0 } : end, end, text: above + below }, above, below, line };
}

/** The lowest number no footnote in the document uses, cited or defined. */
export function nextFootnoteId(source: string): string {
  const used = new Set([...source.matchAll(/\[\^([A-Za-z0-9_-]+)\]/g)].map((match) => match[1]));
  let id = 1;
  while (used.has(String(id))) id++;
  return String(id);
}

export interface FootnotePlan {
  readonly edits: readonly Replacement[];
  /** Where the note's own text goes, once the edits are made. */
  readonly caret: Place;
}

/** A reference at `caret` and its definition at the end of the document. */
export function planFootnote(source: string, caret: Place): FootnotePlan | null {
  if (codeLines(source).has(caret.line)) return null;
  const doc = new LfText(source);
  const id = nextFootnoteId(source);
  const reference = `[^${id}]`;
  const at = doc.offsetAt(caret);
  const cited = doc.text.slice(0, at) + reference + doc.text.slice(at);

  const end = cited.trimEnd().length;
  const definition = (parseWithLines(cited).at(-1)?.block.kind === 'footnoteDefinition' ? '\n' : '\n\n') + `${reference}: `;
  const result = cited.slice(0, end) + definition + cited.slice(end);

  // Everything else must still be the same kind of block, with the reference
  // somewhere a reader will meet it.
  const before = parseWithLines(source).map((placed) => placed.block.kind);
  const after = parseWithLines(result).map((placed) => placed.block);
  const note = after.pop();
  if (note?.kind !== 'footnoteDefinition' || note.id !== id) return null;
  const kinds = after.map((block) => block.kind);
  if (isBlank(doc.lines[caret.line])) kinds.splice(kinds.lastIndexOf('paragraph'), 1);
  if (kinds.length !== before.length || [...kinds].sort().join() !== [...before].sort().join()) return null;
  if (!after.some((block) => block.kind !== 'note' && JSON.stringify(block).includes(reference))) return null;

  const defineAt = end - reference.length;
  const place = doc.placeAt(at);
  return {
    edits:
      defineAt === at
        ? [{ start: place, end: place, text: reference + definition }]
        : [
            { start: place, end: place, text: reference },
            { start: doc.placeAt(defineAt), end: doc.placeAt(defineAt), text: definition },
          ],
    caret: new LfText(result).placeAt(end + definition.length),
  };
}

export const NOTE_SNIPPET = '<!-- note: $0 -->';

/** The diagram fences, each with a starter that draws. */
export const DIAGRAMS: readonly { readonly label: string; readonly description: string; readonly snippet: string }[] = [
  { label: 'Mermaid', description: 'flowcharts, sequences, Gantt charts', snippet: '```mermaid\n${1:graph TD\n    A[Start] --> B[End]}\n```' },
  { label: 'PlantUML', description: 'UML diagrams, mind maps', snippet: '```plantuml\n@startuml\n${1:Alice -> Bob: Hello}\n@enduml\n```' },
  { label: 'Graphviz', description: 'graphs in DOT', snippet: '```dot\ndigraph G {\n    ${1:A -> B}\n}\n```' },
  { label: 'Plot', description: 'a chart of a function or points', snippet: '```plot\n${1:sin(x)}\n```' },
];
