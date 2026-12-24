//
//  diagramChecker.ts
//  md.vscode — what Mermaid and PlantUML have against a diagram, asked without
//  a page.
//
//  Both engines are the vendored files the preview runs, loaded into a context
//  of their own with as much of a browser as they look for. Nothing here draws:
//
//    * Mermaid has a `parse`, which is the first half of its `render`. All it
//      wants is a document for DOMPurify to find. With none to work on DOMPurify
//      hands text back as it came, which is fine for text nobody will see.
//    * PlantUML has only `renderToString`, and reports a mistake by drawing a
//      page about it, so it gets elements that can be measured and the page is
//      read back. A kind it lays out through Graphviz asks for the global `Viz`
//      once its text has been read without a mistake. The one here refuses, and
//      the refusal says two things: the text is good, and the built-in preview,
//      which has no `Viz` either, cannot draw it (`test/plantuml-csp.test.ts`).
//
//  VS Code only; the apps have no equivalent. No `vscode` in here: it runs in
//  the worker of `diagramWorker.ts`, and directly in the tests.
//

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';

export type CheckedKind = 'mermaid' | 'plantuml';

export interface DiagramFault {
  readonly message: string;
  /** The line of the diagram, from 0, when the engine says. */
  readonly line: number | null;
  /** Nothing wrong with it; the built-in preview just cannot draw its kind. */
  readonly previewOnly?: true;
}

export type DiagramChecker = (kind: CheckedKind, source: string) => Promise<DiagramFault | null>;

export function createDiagramChecker(richDirectory: string): DiagramChecker {
  let mermaid: Mermaid | undefined;
  let plantuml: PlantUml | undefined;
  return (kind, source) =>
    kind === 'mermaid'
      ? mermaidFault((mermaid ??= loadMermaid(richDirectory)), source)
      : plantumlFault((plantuml ??= loadPlantUml(richDirectory)), source);
}

/** A global object with what both engines expect of any host, and a console that says nothing. */
function sandbox(extra: Record<string, unknown>): Record<string, unknown> {
  const quiet = (): void => undefined;
  const console = { log: quiet, info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet };
  const global: Record<string, unknown> = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone,
    performance, URL, TextEncoder, TextDecoder, ...extra,
  };
  global.window = global.self = global.globalThis = global;
  return vm.createContext(global) as Record<string, unknown>;
}

// MARK: - Mermaid

interface Mermaid {
  initialize(options: { startOnLoad: boolean; securityLevel: string }): void;
  parse(source: string): Promise<unknown>;
}

function loadMermaid(rich: string): Mermaid {
  class Node {}
  const nothing = (): void => undefined;
  const context = sandbox({
    Node, Element: Node, DocumentFragment: Node, HTMLTemplateElement: Node, HTMLFormElement: Node, NamedNodeMap: Node,
    DOMParser: Node, NodeFilter: {}, addEventListener: nothing,
    document: {
      nodeType: 9, implementation: {}, currentScript: null, addEventListener: nothing,
      createElement: () => ({}), getElementsByTagName: () => [],
    },
  });
  new vm.Script(fs.readFileSync(path.join(rich, 'mermaid.min.js'), 'utf8')).runInContext(context);
  const mermaid = context.mermaid as Mermaid;
  // As md-init.js does.
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
  return mermaid;
}

/** What a missing piece of browser throws, as against what Mermaid says about a diagram. */
const NOT_ABOUT_THE_DIAGRAM = new Set(['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError']);

async function mermaidFault(mermaid: Mermaid, source: string): Promise<DiagramFault | null> {
  try {
    await mermaid.parse(source);
    return null;
  } catch (thrown) {
    const { name, message } = thrown as Error;
    if (typeof message !== 'string' || NOT_ABOUT_THE_DIAGRAM.has(name)) return null;
    const lines = parsedLines(source);
    if (message.startsWith('No diagram type detected')) {
      return { message: 'the first line names no Mermaid diagram type', line: lines[0] ?? null };
    }
    const at = /\bon line (\d+)/.exec(message);
    let line: number | null = null;
    if (at !== null) {
      // At the end of the text Mermaid can name a line past the last one written.
      const written = source.split(/\r\n?|\n/);
      let k = Math.min(Number(at[1]), lines.length) - 1;
      while (k > 0 && written[lines[k]].trim() === '') k--;
      line = lines[k] ?? null;
    }
    return { message: mermaidMessage(message), line };
  }
}

/** Mermaid's message on one line, without the line number and the excerpt the underline makes needless. */
function mermaidMessage(message: string): string {
  const expecting = /^Expecting (.*), got (.*)$/m.exec(message);
  if (expecting !== null) {
    // A long list of what could have come next is a list of the grammar.
    const few = expecting[1].split(', ').length <= 4;
    return `syntax error, unexpected ${expecting[2]}${few ? `, expected ${expecting[1].split(', ').join(' or ')}` : ''}`;
  }
  return message
    .replace(/^Parsing failed: /, '')
    .split('\n')[0]
    .replace(/ on line \d+(?:, column \d+)?/g, '')
    .trim();
}

/**
 * For each line of the text Mermaid parses, the line of `source` it is.
 *
 * Mermaid takes the front matter, the `%%{…}%%` directives and the comments out
 * first and counts its lines in what is left. These are its own three patterns,
 * in its own order, applied to the text and to a note of where each character
 * came from.
 */
export function parsedLines(source: string): number[] {
  let text = '';
  let from: number[] = [];
  let line = 0;
  for (const character of source.replace(/\r\n?/g, '\n').split('')) {
    text += character;
    from.push(line);
    if (character === '\n') line++;
  }
  const remove = (pattern: RegExp): void => {
    const keep: number[] = [];
    let rest = '';
    let cursor = 0;
    for (const match of [...text.matchAll(pattern), null]) {
      const start = match?.index ?? text.length;
      rest += text.slice(cursor, start);
      for (let k = cursor; k < start; k++) keep.push(from[k]);
      cursor = start + (match?.[0].length ?? 0);
    }
    text = rest;
    from = keep;
  };
  remove(/^-{3}\s*[\n\r](.*?)[\n\r]-{3}\s*[\n\r]+/gs);
  remove(/%{2}{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!}%{2}).|\r?\n)*))?\s*(?:}%{2})?/gi);
  remove(/^\s*%%(?!{)[^\n]+\n?/gm);
  remove(/^\s+/g);
  return text.split('\n').reduce<{ at: number; lines: number[] }>(
    ({ at, lines }, content) => {
      if (at < from.length) lines.push(from[at]);
      return { at: at + content.length + 1, lines };
    },
    { at: 0, lines: [] },
  ).lines;
}

// MARK: - PlantUML

type PlantUml = (lines: string[], done: (svg: string) => void, failed: (error: unknown) => void, options: object) => void;

/** What the stand-in `Viz` refuses with. */
const NEEDS_GRAPHVIZ = 'md: this kind needs Graphviz';

/** An element PlantUML can build a drawing from and measure text with. */
class DrawnElement {
  readonly children: DrawnElement[] = [];
  readonly style = {};
  readonly attributes: Record<string, string> = {};
  readonly firstChild = null;
  textContent = '';

  constructor(readonly tagName: string) {}
  getContext(): object {
    return {
      font: '',
      measureText: (text: string) => ({
        width: text.length * 7, actualBoundingBoxAscent: 9, actualBoundingBoxDescent: 3, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3,
      }),
    };
  }
  getBBox(): object {
    return { x: 0, y: -10, width: String(this.textContent).length * 7, height: 13 };
  }
  getComputedTextLength(): number {
    return String(this.textContent).length * 7;
  }
  setAttribute(name: string, value: unknown): void {
    this.attributes[name] = String(value);
  }
  setAttributeNS(_: unknown, name: string, value: unknown): void {
    this.attributes[name] = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  appendChild(child: DrawnElement): DrawnElement {
    this.children.push(child);
    return child;
  }
  removeChild(): void {}
  remove(): void {}
}

interface DrawnText {
  readonly fill: string;
  readonly text: string;
}

function drawnTexts(element: DrawnElement): DrawnText[] {
  const own = element.tagName === 'text' ? [{ fill: (element.attributes.fill ?? '').toUpperCase(), text: String(element.textContent) }] : [];
  return [...own, ...element.children.flatMap((child) => (child instanceof DrawnElement ? drawnTexts(child) : []))];
}

function loadPlantUml(rich: string): PlantUml {
  const source = fs.readFileSync(path.join(rich, 'plantuml.js'), 'utf8');
  // It is an ES module by its last line alone, and a script cannot export.
  const last = /export\s*\{\s*([\w$]+) as render,\s*([\w$]+) as renderToString\s*\};?\s*$/.exec(source);
  if (last === null) throw new Error('plantuml.js does not end in the export this reads');
  const context = sandbox({
    document: {
      createElement: (name: string) => new DrawnElement(name),
      createElementNS: (_: unknown, name: string) => new DrawnElement(name),
      createTextNode: () => new DrawnElement('#text'),
      getElementById: () => null,
      body: new DrawnElement('body'),
      documentElement: new DrawnElement('html'),
    },
    // Not the markup, only its words: that is all that is read back.
    XMLSerializer: class {
      serializeToString(root: DrawnElement): string {
        return JSON.stringify(drawnTexts(root));
      }
    },
    navigator: { userAgent: '' },
    location: { href: '' },
    Viz: { instance: () => Promise.reject(new Error(NEEDS_GRAPHVIZ)) },
  });
  new vm.Script(`${source.slice(0, last.index)};globalThis.mdRenderToString=${last[2]};`).runInContext(context);
  return context.mdRenderToString as PlantUml;
}

/** The colours of PlantUML's error page: its listing and its verdict. */
const LISTING = '#33FF02';
const VERDICT = '#FF0000';

async function plantumlFault(render: PlantUml, source: string): Promise<DiagramFault | null> {
  const lines = source.split('\n');
  let texts: DrawnText[];
  try {
    texts = JSON.parse(await new Promise<string>((resolve, reject) => render(lines, resolve, reject, {}))) as DrawnText[];
  } catch (thrown) {
    const message = String((thrown as Error | null)?.message ?? thrown);
    if (message.includes(NEEDS_GRAPHVIZ)) {
      return {
        message: 'the built-in preview cannot draw this kind of diagram and shows its source. The full diagram preview and the exports draw it.',
        line: null,
        previewOnly: true,
      };
    }
    // Without its last line the engine runs off the end of the text.
    if (!lines.some((line) => /^\s*@end/.test(line))) return { message: 'there is no @end line to close the diagram', line: null };
    return null;
  }

  const [first, second] = texts;
  if (first === undefined) return null;
  if (first.fill === LISTING && first.text.startsWith('PlantUML version')) {
    const at = /\(line (\d+)\)/.exec(second?.text ?? '');
    const verdict = texts.filter((text) => text.fill === VERDICT).map((text) => text.text.trim()).join(' ');
    return {
      message: verdict.replace(/\s*\(Assumed diagram type: [^)]*\)/, '').replace(/^Syntax Error\?$/, 'syntax error') || 'syntax error',
      line: at === null ? null : Number(at[1]) - 1,
    };
  }
  if (first.text.startsWith('Diagram not supported by this release')) {
    const opening = lines[0].trim();
    return {
      message: opening.startsWith('@start') ? `this version of PlantUML cannot draw ${opening.split(/\s/)[0]}` : 'the first line must be @startuml, or another @start line',
      line: 0,
    };
  }
  // The JSON and YAML kinds have a page of one sentence.
  if (texts.length === 1 && /^Your data does not sound like/.test(first.text)) return { message: first.text, line: null };
  return null;
}
