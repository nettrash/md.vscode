//
//  fake-editor.ts
//  An editor over a string, for the editing commands' tests.
//

import * as vscode from 'vscode';

import type { EditingEditor } from '../src/editing/commands';
import { plainText } from '../src/editing/insert';

/**
 * An editor over marked-up text: `[` … `]` is a selection and `|` a caret,
 * written ⟦ ⟧ and ‸ so that Markdown's own brackets can be used. Reading it
 * back with `show` gives the same notation.
 */
export function open(marked: string, options: { stale?: boolean } = {}) {
  const crlf = marked.includes('\r\n');
  let text = '';
  const offsets: [number, number][] = [];
  for (const c of marked) {
    if (c === '⟦') offsets.push([text.length, -1]);
    else if (c === '⟧') offsets[offsets.length - 1][1] = text.length;
    else if (c === '‸') offsets.push([text.length, text.length]);
    else text += c;
  }
  const lineStarts = (): number[] => [0, ...[...text.matchAll(/\r?\n/g)].map((m) => m.index + m[0].length)];
  const offsetAt = (p: vscode.Position): number => lineStarts()[p.line] + p.character;
  const positionAt = (o: number): vscode.Position => {
    const starts = lineStarts();
    const line = starts.filter((s) => s <= o).length - 1;
    return new vscode.Position(line, o - starts[line]);
  };
  let edits = 0;
  const editor = {
    document: { getText: () => text, eol: crlf ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF, languageId: 'markdown' },
    selections: offsets.map(([a, b]) => new vscode.Selection(positionAt(a), positionAt(b))),
    revealRange: () => undefined,
    edit: (build: (edit: unknown) => void): Promise<boolean> => {
      const made: { start: number; end: number; text: string }[] = [];
      build({ replace: (r: vscode.Range, t: string) => made.push({ start: offsetAt(r.start), end: offsetAt(r.end), text: t }) });
      if (options.stale) return Promise.resolve(false);
      made.sort((a, b) => b.start - a.start);
      made.forEach((e, k) => {
        // VS Code throws for these too.
        if (k > 0 && e.end > made[k - 1].start) throw new Error('Overlapping ranges are not allowed!');
        text = text.slice(0, e.start) + e.text + text.slice(e.end);
      });
      edits++;
      return Promise.resolve(true);
    },
    insertSnippet: (snippet: vscode.SnippetString, at: vscode.Position): Promise<boolean> => {
      // The caret goes to the first tab stop, as it does in VS Code.
      const start = offsetAt(at);
      const first = /\$(?:\{1[:}]|0)/.exec(snippet.value)?.index ?? 0;
      text = text.slice(0, start) + plainText(snippet.value) + text.slice(start);
      const caret = positionAt(start + plainText(snippet.value.slice(0, first)).length);
      editor.selections = [new vscode.Selection(caret, caret)];
      return Promise.resolve(true);
    },
  } as unknown as EditingEditor;
  const show = (): string => {
    const marks = editor.selections.flatMap((s) => {
      const [a, b] = [offsetAt(s.start), offsetAt(s.end)];
      return a === b ? [{ at: a, mark: '‸' }] : [{ at: a, mark: '⟦' }, { at: b, mark: '⟧' }];
    });
    marks.sort((a, b) => b.at - a.at);
    return marks.reduce((t, m) => t.slice(0, m.at) + m.mark + t.slice(m.at), text);
  };
  return { editor, show, edits: () => edits };
}
