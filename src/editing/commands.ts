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
//  The setting is on unless switched off, so the key is taken no oftener than it
//  has to be: only while `md.caretInList` says the caret is on a list item, so
//  that every other Enter is VS Code's own and never waits for this process;
//  never in a comment box, which is Markdown too but not the active editor; and
//  not beside Markdown All in One, which continues lists itself, unless the
//  author switched md's on by name.
//

import * as vscode from 'vscode';

import type { Block } from '../render/types';
import type { InlineFormat } from './formatting';
import { DIAGRAMS, NOTE_SNIPPET, plainText, planBlock, planFootnote } from './insert';
import { LfText, linkTarget, planFormat, planLinks, planTasks, type Place, type Replacement, type Span } from './plan';
import { smartEnter } from './smartEnter';
import { parseTableSize, planTables, tableSnippet } from './tables';
import { planToc, type TocOptions } from './toc';

/** As much of a `TextEditor` as the helpers drive. */
export type EditingEditor = Pick<vscode.TextEditor, 'document' | 'selections' | 'edit' | 'insertSnippet' | 'revealRange'>;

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

const eolOf = (editor: EditingEditor): string => (editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');

const STALE = 'the document changed before the edit could be made.';

/** Make the edits as one undo step, then put the selections where they belong. */
async function apply(editor: EditingEditor, edits: readonly Replacement[], selections?: readonly Span[]): Promise<boolean> {
  const before = editor.selections;
  const eol = eolOf(editor);
  const applied = await editor.edit((edit) => {
    for (const e of edits) edit.replace(range(e), e.text.replaceAll('\n', eol));
  });
  if (!applied) {
    inform(STALE);
    return false;
  }
  if (selections === undefined) return true;
  editor.selections = selections.map((span, k) => {
    // A selection made backwards keeps its caret at the front.
    const reversed = before[k].active.line === before[k].start.line && before[k].active.character === before[k].start.character;
    return reversed
      ? new vscode.Selection(position(span.end), position(span.start))
      : new vscode.Selection(position(span.start), position(span.end));
  });
  return true;
}

export async function toggleFormatting(editor: EditingEditor, format: InlineFormat): Promise<void> {
  const plan = planFormat(editor.document.getText(), editor.selections, format);
  if (plan.kind === 'none') return inform('formatting does not apply inside a code block or front matter.');
  if (plan.kind === 'overlap') return inform('the selections share a marker, so nothing was changed.');
  await apply(editor, plan.edits, plan.selections);
}

export async function toggleTasks(editor: EditingEditor): Promise<void> {
  const edits = planTasks(editor.document.getText(), editor.selections);
  if (edits.length === 0) return inform('there is no task on the selected lines.');
  await apply(editor, edits);
}

export async function pasteUrl(editor: EditingEditor): Promise<void> {
  const url = linkTarget(await vscode.env.clipboard.readText());
  if (url === null) return inform('copy a web address (https:, http: or mailto:) first.');
  const plan = planLinks(editor.document.getText(), editor.selections, url);
  if (plan.kind !== 'edit') return inform('a link cannot go here: not in a code block or front matter, nor over a “]” or a blank line.');
  await apply(editor, plan.edits, plan.selections);
}

export async function formatTables(editor: EditingEditor): Promise<void> {
  const plan = planTables(editor.document.getText(), editor.selections, editor.selections.map((selection) => selection.active));
  if (plan === null) return inform('put the caret in a table first.');
  if (plan.edits.length > 0) await apply(editor, plan.edits, plan.selections);
}

/**
 * Put a block on lines of its own, at or below the caret's block. Two edits in
 * one undo step: the first makes an empty line, because VS Code would otherwise
 * give the snippet the indentation of the line it lands on.
 */
async function insertBlock(editor: EditingEditor, snippet: string, kind: Block['kind']): Promise<void> {
  const plan = planBlock(editor.document.getText(), editor.selections[0].active, plainText(snippet), kind);
  if (plan === null) return inform('it cannot be inserted here without changing the text around it.');
  const eol = eolOf(editor);
  const { room } = plan;
  const made = await editor.edit((edit) => edit.replace(range(room), room.text.replaceAll('\n', eol)), { undoStopBefore: true, undoStopAfter: false });
  if (!made) return inform(STALE);
  const at = new vscode.Position(plan.line, 0);
  await editor.insertSnippet(new vscode.SnippetString(snippet.replaceAll('\n', eol)), at, { undoStopBefore: false, undoStopAfter: true });
  editor.revealRange(new vscode.Range(at, at));
}

export async function insertTable(editor: EditingEditor): Promise<void> {
  const answer = await vscode.window.showInputBox({
    title: 'Insert Table',
    prompt: 'Columns × rows, not counting the header',
    value: '3 x 2',
    validateInput: (value) => (parseTableSize(value) === null ? 'Up to 20 columns and 100 rows, such as 3 x 2.' : null),
  });
  const size = answer === undefined ? null : parseTableSize(answer);
  if (size !== null) await insertBlock(editor, tableSnippet(size.columns, size.rows), 'table');
}

export async function insertDiagram(editor: EditingEditor): Promise<void> {
  const pick = await vscode.window.showQuickPick(DIAGRAMS, { title: 'Insert Diagram' });
  if (pick !== undefined) await insertBlock(editor, pick.snippet, 'codeBlock');
}

export const insertNote = (editor: EditingEditor): Promise<void> => insertBlock(editor, NOTE_SNIPPET, 'note');

export async function insertFootnote(editor: EditingEditor): Promise<void> {
  // The end of a selection, never in place of it.
  const plan = planFootnote(editor.document.getText(), editor.selections[0].end);
  if (plan === null) return inform('a footnote cannot go here.');
  if (!(await apply(editor, plan.edits))) return;
  const caret = position(plan.caret);
  editor.selections = [new vscode.Selection(caret, caret)];
  editor.revealRange(new vscode.Range(caret, caret));
}

function tocOptions(editor: EditingEditor): TocOptions {
  const config = vscode.workspace.getConfiguration('md', editor.document.uri);
  const level = config.get<unknown>('toc.maxLevel');
  return {
    maxLevel: typeof level === 'number' && level >= 1 && level <= 6 ? Math.floor(level) : 3,
    style: config.get<unknown>('toc.style') === 'ordered' ? 'ordered' : 'bulleted',
  };
}

export async function updateToc(editor: EditingEditor): Promise<void> {
  const options = tocOptions(editor);
  const caret = editor.selections[0].active;
  const plan = planToc(editor.document.getText(), caret, options);
  switch (plan.kind) {
    case 'empty':
      return inform(`this document has no headings to list, down to level ${options.maxLevel} (md.toc.maxLevel).`);
    case 'unpaired':
      return inform('a <!-- md-toc --> marker is missing its <!-- /md-toc -->, or the other way round. Nothing was changed.');
    case 'refused':
      return inform('it cannot be inserted here without changing the text around it.');
    case 'insert':
      // The caret stays where the author left it.
      await apply(editor, plan.edits, [{ start: caret, end: caret }]);
      return;
    case 'update':
      if (plan.edits.length === 0) return inform('the table of contents is up to date.');
      await apply(editor, plan.edits);
  }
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
  const eol = eolOf(editor);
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

const IN_LIST = 'md.caretInList';
const OTHER_LIST_EXTENSION = 'yzhang.markdown-all-in-one';

/** Whether a line opens as a list item. `smartEnter` has the last word; this only has to miss none. */
export const looksLikeListItem = (line: string): boolean => /^[\s>]*(?:[-*+]|\d{1,9}[.)]) /.test(line);

function wantsEnter(editor: vscode.TextEditor | undefined): boolean {
  if (editor?.document.languageId !== 'markdown') return false;
  if (!looksLikeListItem(editor.document.lineAt(editor.selection.active.line).text)) return false;
  if (vscode.extensions.getExtension(OTHER_LIST_EXTENSION) === undefined) return true;
  const chosen = vscode.workspace.getConfiguration('md').inspect<boolean>('editing.continueLists');
  return (chosen?.workspaceFolderValue ?? chosen?.workspaceValue ?? chosen?.globalValue) === true;
}

/** Keep `md.caretInList`, which the Enter keybinding asks for, true to the caret. */
function trackList(): vscode.Disposable {
  let last: boolean | undefined;
  const update = (): void => {
    const now = wantsEnter(vscode.window.activeTextEditor);
    if (now === last) return;
    last = now;
    void vscode.commands.executeCommand('setContext', IN_LIST, now);
  };
  update();
  return vscode.Disposable.from(
    vscode.window.onDidChangeTextEditorSelection(update),
    vscode.window.onDidChangeActiveTextEditor(update),
    vscode.workspace.onDidChangeConfiguration(update),
    vscode.extensions.onDidChange(update),
  );
}

export function registerEditing(context: vscode.ExtensionContext): void {
  const register = (id: string, run: (editor: vscode.TextEditor) => Promise<void>): vscode.Disposable =>
    vscode.commands.registerCommand(id, () => {
      const editor = markdownEditor();
      return editor === null ? inform('open a Markdown document first.') : run(editor);
    });
  context.subscriptions.push(
    trackList(),
    ...Object.entries(FORMATS).map(([id, format]) => register(id, (editor) => toggleFormatting(editor, format))),
    register('md.toggleTask', toggleTasks),
    register('md.insertTable', insertTable),
    register('md.formatTable', formatTables),
    register('md.insertFootnote', insertFootnote),
    register('md.insertNote', insertNote),
    register('md.insertDiagram', insertDiagram),
    register('md.pasteUrl', pasteUrl),
    register('md.updateToc', updateToc),
    vscode.commands.registerCommand('md.continueListOnEnter', onEnter),
  );
}
