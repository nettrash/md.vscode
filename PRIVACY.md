# Privacy Policy

**Effective date:** 1 August 2026
**Applies to:** md for VS Code — the Visual Studio Code Markdown
extension published by nettrash. This policy is versioned alongside the
extension's source code; the most recent commit on `master` is
authoritative.

## TL;DR

md **does not collect, transmit, sell, or share any data.** It contains
no analytics, no advertising SDKs, no third-party trackers, and no
servers operated by us. The documents you open and edit stay where you
put them — in the folder you opened, on the machine you opened it on.

If that already answers your question, you don't need to read the rest.

## What we collect

**Nothing.** md has no account to create, no email to register, and no
telemetry. It registers no telemetry channel with the editor, calls no
reporting API, and contacts no servers of ours — there are none. The one
time the extension touches the network at all is when a document you
opened points at an image by remote URL, and the preview fetches that
image so it can be shown — or, when you export an EPUB, its front matter
names its cover by an `https:` URL (see **Permissions** below).

Visual Studio Code itself is another matter, and it would be dishonest to
let the sentence above stand for the whole editor. VS Code collects its
own telemetry about how the editor is used, governed by your own
`telemetry.telemetryLevel` setting and by Microsoft's privacy statement,
not by this one. This extension **adds nothing to that stream and reads
nothing from it.** Separately, because the extension is distributed
through the Marketplace, Microsoft reports install and rating counts to
us as aggregate numbers on a publisher dashboard; nothing in them
identifies anybody, and the extension sends nothing in order to produce
them.

## Your documents

md is a renderer, not a filing system. The files you open, edit and save
are handled entirely by VS Code — its editors, its workspace, its save
dialogs — and are stored wherever you choose. We never see them. The
extension reads the document you are previewing and writes only the file
or bundle you name when you ask for an export. A TextBundle or TextPack
export also reads the images your document refers to by a relative path,
from the document's own folder only, and copies them into what it
writes. An HTML export puts the same images inside the page it writes,
as they are: a photo keeps any details stored in it, such as where it was
taken. Switching `md.export.embedLocalImages` off stops that. The extension
also works in a folder you have
not trusted (Restricted Mode) and in a virtual workspace such as GitHub
Repositories, because nothing in it runs anything the folder supplies: it
draws the text VS Code hands it with engines carried inside the
extension. In Restricted Mode its two font settings,
`md.preview.bodyFont` and `md.preview.codeFont`, are read from your user
settings only — a folder you have not trusted cannot set them.

It also reads the Markdown document you are **editing**, to point out
where md's deliberate subset of Markdown renders differently from
GitHub's (`md.lint.dialect`). That reading happens in the extension
host on your own machine, in memory, half a second after you stop typing;
the result is a list of positions handed to VS Code's Problems pane and
nothing else. Nothing is stored, nothing is cached between sessions, and
nothing is sent anywhere — there is no service behind it, and no network
call is made for it at all. Switching the setting off stops the reading;
leaving it on sends nothing either way.

The same document is read a second time to find formulas, diagrams and plots that
cannot be drawn (`md.lint.rendering`), with the engines carried inside the
extension and under the same terms: in memory, on your machine, and nothing
is sent.

**Workspace Statistics** reads every Markdown file in the folder you have
open, when you run it and at no other time. It adds up the numbers in
memory, shows them, and keeps nothing.

The clipboard is read in one place: **Paste URL as Link**, when you run it,
reads the copied text to see whether it is a web address. If it is, it
becomes the link's address in your document; if not, it is dropped. The
address is not opened or checked, and nothing is kept.

The extension's own settings are ordinary VS Code settings, written by
the editor into your user or workspace `settings.json` and readable by
you at any time. They are, in full: which palette the preview draws in
(`md.preview.theme`), the two font stacks (`md.preview.bodyFont`,
`md.preview.codeFont`), whether each engine is enabled
(`md.math.enabled`, `md.diagrams.mermaid`, `md.diagrams.graphviz`,
`md.diagrams.plantuml`, `md.diagrams.plot`, `md.highlight.enabled`), the
page size used for PDF export (`md.export.pageSize`), whether an HTML
export carries your local images (`md.export.embedLocalImages`), whether the
Markdown-dialect lint runs and which of its rules (`md.lint.dialect`,
`md.lint.rules`), whether formulas and diagrams that cannot be drawn are
reported (`md.lint.rendering`), whether the status bar shows the word count
(`md.statusBar.wordCount`), whether Enter continues a list
(`md.editing.continueLists`), and how deep a table of contents goes and
whether it is numbered (`md.toc.maxLevel`, `md.toc.style`). Beyond those the extension stores nothing at all: no
database, no cache, no recent-documents list, and nothing in VS Code's
global or workspace state. None of it leaves your machine, and none of it
contains personal information. If a future version remembers anything
else, it is added to this list in the same commit that adds the setting.

## Permissions

VS Code has no permission prompts to grant — no camera, microphone,
contacts, location or photo library exist to ask for, and there is no
tracking prompt. What stands in their place is Workspace Trust, described
above, and the sandbox the preview itself runs in.

That sandbox is worth writing down, because it is the reason the
extension is built the way it is. VS Code's Markdown preview runs under a
content-security policy that, at its default security level, allows
scripts only by a per-render nonce and nothing else. Two things follow.
First, WebAssembly is forbidden there — so Graphviz, which is
WebAssembly, is laid out in the extension host rather than in the page,
and **nothing in this extension ever asks you to lower
`markdown.preview.security`.** The sandbox you already have is the
sandbox it was built to work inside. Second, the engines the preview does
load — KaTeX with mhchem, Mermaid, PlantUML, highlight.js — are read from
the extension's own folder, which the editor adds to the preview's
readable resource roots. They are files that arrived with the extension
and sit on your disk, not code fetched at run time; nothing is downloaded
or updated behind the page.

The extension does use the network for one thing, described above: if a
document you open references an image by remote URL (`![alt](https://…)`),
the preview fetches that image so it can be shown. That request goes
straight to the host **your own document names**, which sees your IP
address exactly as it would if you opened the link in a browser. It
happens only for documents that contain such a link. The same goes for an
EPUB export whose front matter says `cover: https://…`: the export fetches
that one image to put it on the book, and nothing else.

Everything else runs on your machine: the Markdown renderer, the maths
and chemistry typesetting, the syntax highlighting and the diagram
engines (KaTeX, Mermaid, Graphviz, PlantUML) are bundled inside the
extension and work offline.

## Children's privacy

Because md collects no data at all, it collects no data from children.

## Changes to this policy

Any change is committed to this file in the extension's public source
repository, so the history is auditable.

## Contact

Questions: <nettrash@nettrash.me>.
