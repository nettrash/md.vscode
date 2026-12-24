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

import * as vscode from 'vscode';

import { isWarm, warmUp } from '../engines/graphviz';
import { CONFIG_SECTION, readConfig } from '../preview/config';
import { needsGraphviz, renderingFindings, type RenderingFinding } from './rendering';

/** Longer than the dialect lint's: a half-typed formula is not a mistake yet. */
export const RENDERING_DEBOUNCE_MS = 800;

export function toWarning(finding: RenderingFinding): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(
    new vscode.Range(finding.line, finding.column, finding.endLine, finding.endColumn),
    finding.message,
    vscode.DiagnosticSeverity.Warning,
  );
  diagnostic.source = 'md';
  diagnostic.code = finding.code;
  return diagnostic;
}

/** The warnings for a document as the settings stand; undefined when it changed or closed meanwhile. */
export async function warningsFor(document: vscode.TextDocument): Promise<vscode.Diagnostic[] | undefined> {
  const on = vscode.workspace.getConfiguration(CONFIG_SECTION, document.uri).get<boolean>('lint.rendering') !== false;
  if (!on) return [];
  const { math, graphviz, plot } = readConfig(document.uri);
  const { version } = document;
  const source = document.getText();
  if (graphviz && !isWarm() && needsGraphviz(source)) {
    await warmUp();
    if (document.isClosed || document.version !== version) return undefined;
  }
  return renderingFindings(source, { math, graphviz, plot }).map(toWarning);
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
