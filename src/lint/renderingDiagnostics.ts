//
//  renderingDiagnostics.ts
//  md.vscode — the failures of `rendering.ts` in the Problems pane.
//
//  A collection of its own, apart from the dialect lint's: those are remarks
//  about valid Markdown, these are warnings about something that is not drawn,
//  and either can be switched off without the other. The engines run once per
//  pause in typing, and they remember what they were last asked, so only the
//  formula or diagram being edited costs anything.
//
//  One remark is not a warning: a PlantUML kind the built-in preview cannot
//  draw is Information, with a quick fix that opens it in the diagram panel,
//  which can.
//

import * as vscode from 'vscode';

import { checkDiagram, disposeDiagramCheck } from '../engines/diagramCheck';
import { isWarm, warmUp } from '../engines/graphviz';
import { CONFIG_SECTION, readConfig } from '../preview/config';
import { openFencePreview } from '../preview/diagramPreview';
import { needsGraphviz, pageDiagramFinding, pageDiagrams, renderingFindings, type RenderingFinding } from './rendering';

/** Not in the palette: only the quick fix knows which diagram it means. */
const OPEN_COMMAND = 'md.openFullDiagramPreview';

/** Longer than the dialect lint's: a half-typed formula is not a mistake yet. */
export const RENDERING_DEBOUNCE_MS = 800;

export function toDiagnostic(finding: RenderingFinding): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(
    new vscode.Range(finding.line, finding.column, finding.endLine, finding.endColumn),
    finding.message,
    finding.code === 'preview' ? vscode.DiagnosticSeverity.Information : vscode.DiagnosticSeverity.Warning,
  );
  diagnostic.source = 'md';
  diagnostic.code = finding.code;
  return diagnostic;
}

/** The findings for a document as the settings stand; undefined when it changed or closed meanwhile. */
export async function warningsFor(document: vscode.TextDocument, check = checkDiagram): Promise<vscode.Diagnostic[] | undefined> {
  const on = vscode.workspace.getConfiguration(CONFIG_SECTION, document.uri).get<boolean>('lint.rendering') !== false;
  if (!on) return [];
  const { math, graphviz, plot, mermaid, plantuml } = readConfig(document.uri);
  const { version } = document;
  const stale = (): boolean => document.isClosed || document.version !== version;
  const source = document.getText();
  if (graphviz && !isWarm() && needsGraphviz(source)) {
    await warmUp();
    if (stale()) return undefined;
  }
  const findings = renderingFindings(source, { math, graphviz, plot });
  for (const diagram of pageDiagrams(source)) {
    if (diagram.kind === 'mermaid' ? !mermaid : !plantuml) continue;
    const finding = await pageDiagramFinding(diagram, check);
    if (stale()) return undefined;
    if (finding !== null) findings.push(finding);
  }
  return findings.map(toDiagnostic);
}

export function registerRenderingDiagnostics(context: vscode.ExtensionContext): void {
  const collection = vscode.languages.createDiagnosticCollection('md-rendering');
  const pending = new Map<string, ReturnType<typeof setTimeout>>();

  const cancel = (document: vscode.TextDocument): void => {
    const id = document.uri.toString();
    clearTimeout(pending.get(id));
    pending.delete(id);
  };
  const check = async (document: vscode.TextDocument): Promise<void> => {
    try {
      const warnings = await warningsFor(document);
      if (warnings !== undefined && !document.isClosed) collection.set(document.uri, warnings);
    } catch (error) {
      console.error('[md] checking formulas and diagrams failed', error);
    }
  };
  const schedule = (document: vscode.TextDocument): void => {
    if (document.languageId !== 'markdown') return;
    cancel(document);
    pending.set(
      document.uri.toString(),
      setTimeout(() => {
        pending.delete(document.uri.toString());
        void check(document);
      }, RENDERING_DEBOUNCE_MS),
    );
  };

  context.subscriptions.push(
    // First, so that it goes before the collection a late timer would write to.
    { dispose: () => [...pending.values()].forEach((timer) => clearTimeout(timer)) },
    collection,
    { dispose: disposeDiagramCheck },
    vscode.commands.registerCommand(OPEN_COMMAND, async (uri: vscode.Uri, line: number) => {
      openFencePreview(await vscode.workspace.openTextDocument(uri), line);
    }),
    vscode.languages.registerCodeActionsProvider(
      { language: 'markdown' },
      {
        provideCodeActions: (document, _range, { diagnostics }) =>
          diagnostics
            .filter((diagnostic) => diagnostic.source === 'md' && diagnostic.code === 'preview')
            .map((diagnostic) => {
              const action = new vscode.CodeAction('Open Full Diagram Preview', vscode.CodeActionKind.QuickFix);
              action.command = { command: OPEN_COMMAND, title: action.title, arguments: [document.uri, diagnostic.range.start.line] };
              action.diagnostics = [diagnostic];
              return action;
            }),
      },
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument((event) => schedule(event.document)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      cancel(document);
      collection.delete(document.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!['lint.rendering', 'math', 'diagrams'].some((key) => event.affectsConfiguration(`${CONFIG_SECTION}.${key}`))) return;
      vscode.workspace.textDocuments.forEach(schedule);
    }),
  );
  vscode.workspace.textDocuments.forEach(schedule);
}
