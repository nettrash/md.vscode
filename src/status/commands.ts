//
//  commands.ts
//  md.vscode — Document Statistics and Workspace Statistics.
//
//  Both show a list and change nothing. The workspace one runs only when asked,
//  one file at a time with a pause between them, so the extension host keeps
//  answering the editor, and Cancel stops it at the next file. Files are read
//  as bytes, not opened as documents: opening one would have every extension
//  in the window look at it.
//

import * as path from 'node:path';

import * as vscode from 'vscode';

import { MARKDOWN_EXTENSIONS } from '../export/batch';
import { selectionCount } from './count';
import { addStatistics, documentStatistics, noStatistics, statisticsSections, type Statistics, type StatisticsSection } from './statistics';

/** A larger file is left out of a workspace count: it would hold up the editor while it is counted. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

const inform = (message: string): void => void vscode.window.showInformationMessage(`md: ${message}`);

async function show(title: string, sections: readonly StatisticsSection[]): Promise<void> {
  const items = sections.flatMap(({ title: label, rows }): vscode.QuickPickItem[] => [
    { label, kind: vscode.QuickPickItemKind.Separator },
    ...rows.map((row) => ({ label: row.label, description: row.value })),
  ]);
  await vscode.window.showQuickPick(items, { title, placeHolder: 'Type to filter, Escape to close' });
}

export async function showDocumentStatistics(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (editor === undefined || editor.document.languageId !== 'markdown') return inform('open a Markdown document first.');
  const { document } = editor;
  const selection = selectionCount(editor.selections.map((range) => document.getText(range)));
  await show(`Statistics: ${path.posix.basename(document.uri.path)}`, statisticsSections(documentStatistics(document.getText()), selection));
}

export interface WorkspaceCount {
  readonly total: Statistics;
  readonly files: number;
  /** Too large, or unreadable. */
  readonly skipped: number;
}

/** Count `uris` one after another; null when cancelled. */
export async function countFiles(
  uris: readonly vscode.Uri[],
  read: (uri: vscode.Uri) => Promise<string | null>,
  token: { readonly isCancellationRequested: boolean },
  progress: (done: number) => void = () => undefined,
): Promise<WorkspaceCount | null> {
  let total = noStatistics();
  let files = 0;
  for (let index = 0; index < uris.length; index++) {
    // Lets keystrokes and the Cancel button through.
    await new Promise((resolve) => setImmediate(resolve));
    if (token.isCancellationRequested) return null;
    progress(index);
    const text = await read(uris[index]);
    if (text === null) continue;
    total = addStatistics(total, documentStatistics(text));
    files++;
  }
  return token.isCancellationRequested ? null : { total, files, skipped: uris.length - files };
}

/** The text of a file: the editor's when it is open, so unsaved edits count. */
async function readText(uri: vscode.Uri): Promise<string | null> {
  const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());
  if (open !== undefined) return open.getText();
  try {
    if ((await vscode.workspace.fs.stat(uri)).size > MAX_FILE_BYTES) return null;
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return null;
  }
}

export async function showWorkspaceStatistics(): Promise<void> {
  if (!vscode.workspace.workspaceFolders?.length) return inform('open a folder first.');
  const counted = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'md: counting the workspace…', cancellable: true },
    async (progress, token) => {
      const extensions = MARKDOWN_EXTENSIONS.map((extension) => extension.slice(1)).join(',');
      const uris = await vscode.workspace.findFiles(`**/*.{${extensions}}`, '**/node_modules/**', undefined, token);
      return countFiles(uris, readText, token, (done) =>
        progress.report({ message: `${done + 1} of ${uris.length}`, increment: 100 / uris.length }),
      );
    },
  );
  if (counted === null) return;
  const { total, files, skipped } = counted;
  if (files + skipped === 0) return inform('this workspace has no Markdown files.');
  const left = skipped === 0 ? '' : `, ${skipped.toLocaleString()} left out (over 2 MB or unreadable)`;
  await show(`Statistics: ${files.toLocaleString()} Markdown ${files === 1 ? 'file' : 'files'}${left}`, statisticsSections(total));
}

export function registerStatistics(context: vscode.ExtensionContext): void {
  const register = (id: string, run: () => Promise<void>): vscode.Disposable =>
    vscode.commands.registerCommand(id, async () => {
      try {
        await run();
      } catch (error) {
        console.error(`[md] ${id} failed`, error);
        void vscode.window.showErrorMessage(`md: ${id} failed — ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  context.subscriptions.push(
    register('md.documentStatistics', showDocumentStatistics),
    register('md.workspaceStatistics', showWorkspaceStatistics),
  );
}
