//
//  diagram-checker.test.ts
//  md.vscode — Mermaid and PlantUML asked about a diagram without a page.
//

import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { build } from 'esbuild';
import { beforeEach, describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { createDiagramChecker, parsedLines } from '../src/engines/diagramChecker';
import { pageDiagramFinding, pageDiagrams } from '../src/lint/rendering';
import { warningsFor } from '../src/lint/renderingDiagnostics';
import { stub } from './vscode-stub';

const check = createDiagramChecker(path.join(__dirname, '..', 'media', 'rich'));
const mermaid = (source: string) => check('mermaid', source);
const plantuml = (...lines: string[]) => check('plantuml', lines.join('\n'));

beforeEach(() => stub());

describe('Mermaid', () => {
  it.each([
    'flowchart LR\n A[Hello <b>x</b>] -->|yes| B{q}\n click A "https://x.y"', 'sequenceDiagram\n A->>B: hi', 'classDiagram\n class A{+int x}\n A <|-- B',
    'stateDiagram-v2\n [*] --> A', 'erDiagram\n A ||--o{ B : has', 'gantt\n title x\n section s\n a :a1, 2024-01-01, 3d', 'pie title x\n "a" : 3',
    'gitGraph\n commit\n branch b', 'mindmap\n root\n  a', 'timeline\n title x\n 2020 : a', 'quadrantChart\n x-axis a --> b\n A: [0.1,0.2]',
    'journey\n title x\n section s\n a: 5: Me', 'requirementDiagram\n requirement r {\n id: 1\n }', 'C4Context\n Person(a,"b")', 'sankey-beta\n a,b,3',
    'xychart-beta\n bar [1,2]', 'block-beta\n a b', 'architecture-beta\n group a(cloud)[A]', 'packet-beta\n 0-15: "a"', 'kanban\n a\n  b[c]',
  ])('has nothing against %j', async (source) => {
    expect(await mermaid(source)).toBeNull();
  });

  it('says what is wrong, and on which line of what was written', async () => {
    expect(await mermaid('sequenceDiagram\n A->>B hi\n B->>A: x')).toEqual({ message: "syntax error, unexpected 'NEWLINE', expected 'TXT'", line: 1 });
    expect(await mermaid('graph TD\n A-->\n B--x>C')).toEqual({ message: "syntax error, unexpected 'TAGEND'", line: 2 });
    expect(await mermaid('pie\n "a" : x')).toMatchObject({ message: expect.stringContaining('unexpected character'), line: 1 });
    expect(await mermaid('nonsense')).toEqual({ message: 'the first line names no Mermaid diagram type', line: 0 });
    expect(await mermaid('graph TD\n A-->\n\n')).toMatchObject({ line: 1 });
  });

  it('counts past what Mermaid takes out before it reads', async () => {
    for (const before of ['---\ntitle: x\n---\n', '---\ntitle: x\n---\n\n\n', '%% note\n', '\n\n', '%%{init: {"theme":"dark"}}%%\n', '%% a\n\n  %% b\n%%{init: {\n"theme":"dark"}}%%\n']) {
      const source = `${before}sequenceDiagram\n %% comment\n A->>B: ok\n A->>B hi\n B->>A: x`;
      expect((await mermaid(source))?.line, JSON.stringify(before)).toBe(source.split('\n').indexOf(' A->>B hi'));
    }
    expect(parsedLines('a\r\n%% b\r\nc')).toEqual([0, 2]);
  });
});

describe('PlantUML', () => {
  it('has nothing against a diagram it lays out itself', async () => {
    expect(await plantuml('@startuml', 'A -> B : [From textarea (line 3) ]', 'A -> B : Syntax Error?', '@enduml')).toBeNull();
    expect(await plantuml('@startuml', 'start', ':x;', 'stop', '@enduml')).toBeNull();
    expect(await plantuml('@startmindmap', '* a', '** b', '@endmindmap')).toBeNull();
    expect(await plantuml('@startjson', '{"a":1}', '@endjson')).toBeNull();
  });

  it('knows a good diagram the built-in preview cannot draw', async () => {
    for (const line of ['A <|-- B', '[*] --> A', '(*) --> "x"', '[C] --> [D]']) {
      expect(await plantuml('@startuml', line, '@enduml'), line).toMatchObject({ previewOnly: true });
    }
    // One box alone needs no layout, and the preview does draw it.
    expect(await plantuml('@startuml', 'class A', '@enduml')).toBeNull();
  });

  it('says what is wrong, and where', async () => {
    expect(await plantuml('@startuml', 'A -> B', "' comment", 'foo bar baz', '@enduml')).toEqual({ message: 'syntax error', line: 3 });
    expect(await plantuml('@startuml', 'class A {', '}', 'class class class {', '@enduml')).toEqual({ message: 'syntax error', line: 3 });
    expect(await plantuml('@startuml', 'A -> B', 'end', '@enduml')).toEqual({ message: 'Cannot create group', line: 2 });
    expect(await plantuml('@startuml', '!include foo.puml', '@enduml')).toEqual({ message: 'cannot include foo.puml', line: 1 });
    expect(await plantuml('@startjson', '{"a":}', '@endjson')).toMatchObject({ message: expect.stringContaining('JSON') });
    expect(await plantuml('A -> B')).toEqual({ message: 'the first line must be @startuml, or another @start line', line: 0 });
    expect(await plantuml('@startsalt', '{ a }', '@endsalt')).toEqual({ message: 'this version of PlantUML cannot draw @startsalt', line: 0 });
    expect(await plantuml('@startuml', 'A -> B')).toEqual({ message: 'there is no @end line to close the diagram', line: null });
  });
});

describe('in a document', () => {
  // One after another, as the worker is asked: PlantUML holds one request at a time.
  const findings = async (source: string) => {
    const found = [];
    for (const diagram of pageDiagrams(source)) found.push(await pageDiagramFinding(diagram, check));
    return found.filter((finding) => finding !== null);
  };

  it('underlines the line, in a quote and past a line the renderer rewrites', async () => {
    expect(await findings('text\n\n> ```mermaid\n> sequenceDiagram\n>   A->>B hi\n>   B->>A: x\n> ```')).toMatchObject([{ code: 'mermaid', line: 4, column: 4, endColumn: 12 }]);
    expect(await findings('```puml\n@startuml\nskinparam participantpadding 5\nA -> B\nfoo bar\n@enduml\n```')).toMatchObject([{ code: 'plantuml', line: 4, column: 0, endColumn: 7 }]);
    expect(await findings('```plantuml\n@startuml\nA <|-- B\n@enduml\n```')).toMatchObject([{ code: 'preview', line: 0, endColumn: 11 }]);
    expect(await findings('```mermaid\n```\n\n```constructor\nx\n```')).toEqual([]);
  });

  it('warns of mistakes and only informs of the preview’s limits, for engines that are on', async () => {
    const text = '```mermaid\nnope\n```\n\n```plantuml\n@startuml\nA <|-- B\n@enduml\n```\n\n```puml\nx\n```';
    const document = { uri: { toString: () => 'x' }, languageId: 'markdown', version: 1, isClosed: false, getText: () => text } as unknown as vscode.TextDocument;
    const seen = async () => (await warningsFor(document, check))?.map((d) => [d.code, d.severity]);
    expect(await seen()).toEqual([['mermaid', 1], ['preview', 2], ['plantuml', 1]]);
    stub({ 'diagrams.plantuml': false });
    expect(await seen()).toEqual([['mermaid', 1]]);
    stub({ 'diagrams.mermaid': false });
    expect(await seen()).toEqual([['preview', 2], ['plantuml', 1]]);
    expect(await warningsFor({ ...document, isClosed: true } as vscode.TextDocument, check)).toBeUndefined();
  });

  const folder = path.join(__dirname, 'fixtures', 'examples');
  it.each(readdirSync(folder).filter((name) => name.endsWith('.md')))('finds no mistake in %s', async (name) => {
    const found = await findings(readFileSync(path.join(folder, name), 'utf8'));
    expect(found.filter((finding) => finding.code !== 'preview')).toEqual([]);
  });
});

describe('the thread itself', () => {
  it('answers one diagram after another, and again after it has been stopped', async () => {
    // Built as esbuild.mjs builds it: the client finds its worker beside it.
    const root = path.join(__dirname, '..');
    const folder = mkdtempSync(path.join(tmpdir(), 'md-diagram-worker-'));
    try {
      const options = { bundle: true, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'error' } as const;
      const client = `export * from './src/engines/diagramCheck'; export { setRichRoot } from './src/engines/paths';`;
      await Promise.all([
        build({ ...options, stdin: { contents: client, resolveDir: root, loader: 'ts' }, outfile: path.join(folder, 'client.js') }),
        build({ ...options, entryPoints: [path.join(root, 'src/engines/diagramWorker.ts')], outfile: path.join(folder, 'diagram-worker.js') }),
      ]);
      const { checkDiagram, disposeDiagramCheck, setRichRoot } = createRequire(__filename)(path.join(folder, 'client.js')) as {
        checkDiagram: typeof check;
        disposeDiagramCheck: () => void;
        setRichRoot: (root: string) => void;
      };
      setRichRoot(root);
      // Asked for all at once: it is the client that keeps them in line.
      const lines = async (n: number) =>
        Promise.all([
          checkDiagram('mermaid', `sequenceDiagram\n A->>B hi ${n}`),
          checkDiagram('plantuml', `@startuml\nA -> B\nfoo bar ${n}\n@enduml`),
          checkDiagram('plantuml', `@startuml\nA${n} <|-- B\n@enduml`),
          checkDiagram('mermaid', `graph TD\n A${n}-->B`),
        ]).then((faults) => faults.map((fault) => fault && (fault.previewOnly ?? fault.line)));
      expect(await lines(1)).toEqual([1, 2, true, null]);
      disposeDiagramCheck();
      expect(await lines(2)).toEqual([1, 2, true, null]);
      disposeDiagramCheck();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
