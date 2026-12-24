//
//  extension.ts
//  md.vscode — activation, commands, and the one export VS Code comes looking
//  for.
//
//  This file is deliberately thin. The parity core knows nothing about VS
//  Code, the engines know nothing about the preview, and the preview knows
//  nothing about exporting; the wiring between them lives here and nowhere
//  else, so that the layering rule stays checkable by reading four imports.
//
//  ACTIVATION, AND WHY NOTHING HERE IS AWAITED
//  -------------------------------------------
//  `activate` must return synchronously, because VS Code reads
//  `extension.exports.extendMarkdownIt` immediately after awaiting activation
//  and calls it on the very next render. Warming Graphviz means compiling
//  1.4 MB of inlined WebAssembly; awaiting that would hold up the first
//  preview of every session for the sake of documents that mostly contain no
//  diagrams at all. So the warm-up runs alongside, and when it lands we ask
//  the preview to render again — the second render finds the engine warm and
//  the diagrams appear. Until then `renderGraphvizSync` returns `null` and
//  each block keeps its DOT source on screen, which is the family's rule for
//  a diagram that has not rendered: show the source, never a hole.
//

import * as vscode from 'vscode';

//
//  The six commands declared in `package.json`, the two arguments a menu
//  passes them, and the batch export one of those arguments makes possible,
//  all live in `./commands` — which is also the only place that catches what
//  the export layer throws and turns it into a message the author can read.
//
import { registerCommands } from './commands';
import { warmUp } from './engines/graphviz';
import { setRichRoot } from './engines/paths';
//
//  The dialect lint: an Information-level diagnostic wherever md's deliberate
//  subset renders a document differently from the engine it was written for.
//  It owns a `DiagnosticCollection` and a debounce timer per document, which
//  is why it has a `dispose` of its own beside the subscriptions.
//
import { disposeDialectLint, registerDialectLint } from './lint/diagnostics';
import { registerRenderingDiagnostics } from './lint/renderingDiagnostics';
import { richDirectory } from './preview/assets';
import { affectsPreview, readConfig } from './preview/config';
import { disposeDiagramPreviews, registerDiagramPreviews } from './preview/diagramPreview';
import { registerEditing } from './editing/commands';
import { registerGoTo } from './navigate/goTo';
import { registerStatistics } from './status/commands';
import { registerWordCount } from './status/wordCount';
import { extendMarkdownIt } from './preview/markdownItHook';

/** The public API object VS Code reads after activating us. */
export interface MdApi {
  extendMarkdownIt(md: any): any;
}

export function activate(context: vscode.ExtensionContext): MdApi {
  // The engines load their vendored copies from disk by absolute path rather
  // than being bundled, so that `media/rich` keeps the exact bytes the three
  // apps ship and the 7.4 MB PlantUML module never enters a JavaScript bundle.
  // They need to be told where that directory is exactly once.
  setRichRoot(richDirectory(context.extensionUri.fsPath));

  registerCommands(context);

  // The standalone `.puml` / `.gv` panels: their own debounce, their own theme
  // listener, and a disposable that closes every open panel. Registered here
  // rather than lazily on the first preview so that everything they own is in
  // `context.subscriptions` from the start.
  registerDiagramPreviews(context);

  // The Markdown-dialect lint. Its diagnostic collection, its listeners and
  // its code-action provider all go into `context.subscriptions`; the one
  // thing VS Code cannot dispose for us is a debounce timer still counting
  // down, hence `disposeDialectLint` in `deactivate` below.
  registerDialectLint(context);

  // Warnings for the formulas, Graphviz diagrams and plots md cannot draw.
  registerRenderingDiagnostics(context);

  // The word and character count in the status bar — the apps' footer.
  registerWordCount(context);

  // Document Statistics and Workspace Statistics: counted when asked, not here.
  registerStatistics(context);

  // Go to Heading… and Go to Note… — the apps' Contents and Notes menus.
  registerGoTo(context);

  // Bold, Italic, Strikethrough, Inline Code and task boxes — the apps' Format
  // menu — and lists that continue on Enter, when the setting is on.
  registerEditing(context);

  context.subscriptions.push(
    // The palette, the two font stacks and `data-md-dark` are baked into the
    // markup we hand the preview — we have no channel to update a live page,
    // and the preview does not re-render itself when the workbench theme
    // changes because its own styling is all CSS variables. So a theme flip
    // has to become a re-render, or a document opened in the light theme
    // keeps its paper background all the way into the dark one.
    vscode.window.onDidChangeActiveColorTheme(() => {
      refreshPreviews();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!affectsPreview(e)) return;
      // Turning Graphviz on mid-session should not require a reload.
      warmGraphviz();
      refreshPreviews();
    }),
  );

  warmGraphviz();

  return { extendMarkdownIt };
}

export function deactivate(): void {
  // Almost nothing to undo: every listener and command is in
  // `context.subscriptions`, which VS Code disposes for us, and the engines hold
  // no handles worth closing — the vendored files are read once and cached in
  // memory.
  //
  // The one exception is a diagram preview panel, because it is not merely a
  // listener: it holds a live Chromium context with up to 11 MB of engines in
  // it, and one left behind is visible in Activity Monitor. Disposing the
  // subscription registered in `activate` already closes them; this call is the
  // belt to that pair of braces, for the shutdown orders in which `deactivate`
  // runs first. It is idempotent.
  disposeDiagramPreviews();

  // And the lint's debounce timers, for the same reason and one more: a timer
  // that fires after the collection has gone would write diagnostics into a
  // disposed object. Also idempotent.
  disposeDialectLint();
}

// MARK: - Graphviz warm-up

/** One warm-up per session; a second call while the first is in flight is a no-op. */
let graphvizWarming = false;

function warmGraphviz(): void {
  if (graphvizWarming) return;
  // Read the window-level value: the setting is `resource`-scoped, but there
  // is no resource to scope to before a document is previewed, and warming an
  // engine the user has switched off everywhere is pure waste.
  if (!readConfig().graphviz) return;

  graphvizWarming = true;
  void warmUp().then(
    () => {
      // Anything rendered while the engine was cold emitted its DOT source
      // instead of an SVG. Rendering again is the only way to fill those in:
      // the built-in preview owns its page and there is no channel by which
      // to patch a single block.
      refreshPreviews();
    },
    (err: unknown) => {
      // Let a later configuration change try again — a failure here is
      // usually a missing or truncated `media/rich/viz-global.js`, which a
      // reinstall fixes.
      graphvizWarming = false;
      console.error('[md] Graphviz failed to warm up; dot blocks will keep their source.', err);
    },
  );
}

// MARK: - Talking to a preview we do not own

/**
 * Ask the built-in Markdown preview to render again.
 *
 * `markdown.preview.refresh` belongs to `vscode.markdown-language-features`.
 * When no preview has been opened that extension may not be running yet and
 * the command will not exist — which is exactly the case in which there is
 * nothing to refresh, so the rejection is swallowed rather than reported. Any
 * other failure is equally harmless: the next keystroke re-renders anyway.
 */
function refreshPreviews(): void {
  void Promise.resolve(vscode.commands.executeCommand('markdown.preview.refresh')).then(
    undefined,
    () => {
      /* No preview to refresh. */
    },
  );
}
