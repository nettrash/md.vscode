//
//  commands.ts
//  md.vscode — the editing helpers, wired to the editor.
//
//  WHY ENTER IS A KEYBINDING AND NOT A CHANGE LISTENER
//  ---------------------------------------------------
//  A listener would see the newline only after VS Code had made it: with its
//  auto-indent already in it, as a second undo step, and again on every undo
//  and redo. The keybinding in `package.json` exists only while
//  `md.editing.continueLists` is on, so with the setting off Enter never comes
//  near this extension, and with it on a continued item is one edit. Whenever
//  the family rule has nothing to say about a list, `type` runs, which is what
//  the key does anyway.
//

import * as vscode from 'vscode';

import type { InlineFormat } from './formatting';
import { LfText, planFormat, planTasks, type Place, type Span } from './plan';
import { smartEnter } from './smartEnter';

/** As much of a `TextEditor` as the helpers drive. */
export type EditingEditor = Pick<vscode.TextEditor, 'document' | 'selections' | 'edit' | 'revealRange'>;

const FORMATS: Readonly<Record<string, InlineFormat>> = {
  'md.toggleBold': 'bold',
  'md.toggleItalic': 'italic',
  'md.toggleStrikethrough': 'strikethrough',
  'md.toggleInlineCode': 'code',
};

const position = (place: Place): vscode.Position => new vscode.Position(place.line, place.character);
const range = (span: Span): vscode.Range => new vscode.Range(position(span.start), position(span.end));

function inform(message: string): void {
  void vscode.window.showInformationMessage(`md: ${message}`);
}

export async function toggleFormatting(editor: EditingEditor, format: InlineFormat): Promise<void> {
  const before = editor.selections;
  const plan = planFormat(editor.document.getText(), before, format);
  if (plan.kind === 'code') return inform('formatting does not apply inside a code block or front matter.');
  if (plan.kind === 'overlap') return inform('the selections share a marker, so nothing was changed.');

  const eol = editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const applied = await editor.edit((edit) => {
    for (const e of plan.edits) edit.replace(range(e), e.text.replaceAll('\n', eol));
  });
  if (!applied) return inform('the document changed before the edit could be made.');
  editor.selections = plan.selections.map((span, k) => {
    // A selection made backwards keeps its caret at the front.
    const reversed = before[k].active.line === before[k].start.line && before[k].active.character === before[k].start.character;
    return reversed
      ? new vscode.Selection(position(span.end), position(span.start))
      : new vscode.Selection(position(span.start), position(span.end));
  });
}

export async function toggleTasks(editor: EditingEditor): Promise<void> {
  const edits = planTasks(editor.document.getText(), editor.selections);
  if (edits.length === 0) return inform('there is no task on the selected lines.');
  const applied = await editor.edit((edit) => {
    for (const e of edits) edit.replace(range(e), e.text);
  });
  if (!applied) inform('the document changed before the edit could be made.');
}

/** Continue or end the list at the caret. False when Enter should do what it always does. */
export async function continueList(editor: EditingEditor): Promise<boolean> {
  if (editor.selections.length !== 1) return false;
  const doc = new LfText(editor.document.getText());
  const [selection] = editor.selections;
  const enter = smartEnter(doc.text, doc.offsetAt(selection.start), doc.offsetAt(selection.end));
  // Quotes and table rows are the family's too, but not offered here (issue #16).
  if (enter === null || enter.kind !== 'list') return false;

  const end = enter.location + enter.length;
  const eol = editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const applied = await editor.edit((edit) => {
    edit.replace(range({ start: doc.placeAt(enter.location), end: doc.placeAt(end) }), enter.replacement.replaceAll('\n', eol));
  });
  if (!applied) return false;
  const result = new LfText(doc.text.slice(0, enter.location) + enter.replacement + doc.text.slice(end));
  const caret = position(result.placeAt(enter.caret));
  editor.selections = [new vscode.Selection(caret, caret)];
  // Typing scrolls the caret into view; an edit does not.
  editor.revealRange(new vscode.Range(caret, caret));
  return true;
}

function markdownEditor(): vscode.TextEditor | null {
  const editor = vscode.window.activeTextEditor;
  return editor !== undefined && editor.document.languageId === 'markdown' ? editor : null;
}

export async function onEnter(): Promise<void> {
  const editor = markdownEditor();
  if (editor !== null && (await continueList(editor))) return;
  await vscode.commands.executeCommand('type', { text: '\n' });
}

export function registerEditing(context: vscode.ExtensionContext): void {
  const register = (id: string, run: (editor: vscode.TextEditor) => Promise<void>): vscode.Disposable =>
    vscode.commands.registerCommand(id, () => {
      const editor = markdownEditor();
      return editor === null ? inform('open a Markdown document first.') : run(editor);
    });
  context.subscriptions.push(
    ...Object.entries(FORMATS).map(([id, format]) => register(id, (editor) => toggleFormatting(editor, format))),
    register('md.toggleTask', toggleTasks),
    vscode.commands.registerCommand('md.continueListOnEnter', onEnter),
  );
}
