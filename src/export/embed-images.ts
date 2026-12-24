//
//  embed-images.ts
//  md.vscode — the HTML export with its local images inside it.
//
//  `md.export.embedLocalImages`, off by default and VS Code only; the apps have
//  no equivalent. It is a last pass over the finished page, so with the setting
//  off nothing here runs and the export is the family's, byte for byte. With it
//  on, only the value of an `<img src>` changes.
//
//  An image drawn twice is read once but written twice: plain HTML has no way
//  to name one `data:` URL from two `<img>`, and the export carries no script.
//  The total therefore counts what is written, not what is read.
//
//  Pure: no `vscode`, no file system. Reading is the caller's, handed in as
//  `read` with the most bytes it may return.
//

import * as path from 'node:path';

import type { AssetRead } from './asset-reader';
import { recogniseCover } from './epub-metadata';

/** The largest single image embedded, and the most image bytes in one page. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

export type SkipReason = 'missing' | 'outside' | 'unsaved' | 'unsupported' | 'too-large' | 'total' | 'remote';

export interface SkippedImage {
  /** The reference as the page has it. */
  readonly src: string;
  readonly reason: SkipReason;
}

export interface EmbeddedPage {
  readonly html: string;
  /** Each reference left as it was, once, in document order. */
  readonly skipped: readonly SkippedImage[];
}

/**
 * An `<img>` tag as `outerHTML` writes one: every value in double quotes, with
 * any `"` inside escaped, but a `>` not necessarily. In text both would be
 * `&lt;`, so an example in a code block is never a match.
 */
const IMG_TAG = /<img(?=\s)(?:[^>"]|"[^"]*")*>/g;
/** Its attributes one after another, so an `alt` that says `src=` is passed over whole. */
const ATTRIBUTE = /(\s)([^\s"=>/]+)(?:="([^"]*)")?/g;

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', lt: '<', gt: '>', nbsp: '\u00a0', '#39': "'" };

function unescapeAttribute(value: string): string {
  return value.replace(/&(amp|quot|lt|gt|nbsp|#39);/g, (_, name: string) => ENTITIES[name]);
}

/** The type the bytes say they are, whatever the file is called; null for one a page cannot draw. */
export function imageMediaType(data: Uint8Array): string | null {
  const known = recogniseCover(data);
  if (known !== null) return known.mediaType;
  // An SVG has no magic number: it is text whose first element is <svg>. In an
  // <img> it can run no script and load nothing.
  const head = Buffer.from(data.subarray(0, 4096)).toString('utf8').replace(/^\ufeff/, '');
  const rest = head.replace(/^(?:\s+|<\?[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[^\]]*\]\s*)?>)*/i, '');
  return /^<svg[\s>/]/.test(rest) ? 'image/svg+xml' : null;
}

/** The file a reference names, as a browser reads it: no query or fragment, and `%20` a space. */
function filePath(src: string): string {
  const bare = src.replace(/[?#].*$/s, '');
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

/** Put every local image `read` can supply into the page as a `data:` URL. */
export async function embedLocalImages(
  html: string,
  read: (relativePath: string, maxBytes: number) => Promise<AssetRead>,
  limits: { readonly image: number; readonly total: number } = { image: MAX_IMAGE_BYTES, total: MAX_TOTAL_BYTES },
): Promise<EmbeddedPage> {
  const loaded = new Map<string, { readonly url: string; readonly size: number } | SkipReason>();
  const skipped = new Map<string, SkippedImage>();
  let total = 0;

  const load = async (file: string): Promise<{ url: string; size: number } | SkipReason> => {
    const room = Math.min(limits.image, limits.total - total);
    const asset = await read(file, room);
    if (asset.kind === 'too-large') return asset.size > limits.image ? 'too-large' : 'total';
    if (asset.kind !== 'read') return asset.kind;
    const type = imageMediaType(asset.data);
    if (type === null) return 'unsupported';
    return { url: `data:${type};base64,${Buffer.from(asset.data).toString('base64')}`, size: asset.data.length };
  };

  /** The new value for a `src`, null for one that is no business of ours, or why it stays. */
  const replacement = async (src: string): Promise<string | SkipReason | null> => {
    if (src === '' || src.startsWith('#') || /^data:/i.test(src)) return null;
    if (/^(?:https?:|\/\/)/i.test(src)) return 'remote';
    // Any other scheme, `file:` and a drive letter included, and a path from
    // the root: none is beside the document.
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(src) || /^[/\\]/.test(src)) return 'outside';
    const file = filePath(src);
    const key = path.posix.normalize(file);
    let image = loaded.get(key);
    if (image === undefined) {
      image = await load(file);
      loaded.set(key, image);
    }
    if (typeof image === 'string') return image;
    if (total + image.size > limits.total) return 'total';
    total += image.size;
    // A fragment picks a view of an SVG, and still does on a `data:` URL.
    const fragment = image.url.startsWith('data:image/svg') ? (/#[\w-]+$/.exec(src)?.[0] ?? '') : '';
    return image.url + fragment;
  };

  const parts: string[] = [];
  let cursor = 0;
  for (const tag of html.matchAll(IMG_TAG)) {
    const attribute = [...tag[0].matchAll(ATTRIBUTE)].find((m) => m[2] === 'src' && m[3] !== undefined);
    if (attribute === undefined) continue;
    const src = unescapeAttribute(attribute[3]);
    const result = await replacement(src);
    if (result === null) continue;
    if (!result.startsWith('data:')) {
      if (!skipped.has(src)) skipped.set(src, { src, reason: result as SkipReason });
      continue;
    }
    const start = tag.index + attribute.index + ' src="'.length;
    parts.push(html.slice(cursor, start), result);
    cursor = start + attribute[3].length;
  }
  parts.push(html.slice(cursor));
  return { html: parts.join(''), skipped: [...skipped.values()] };
}

const megabytes = (bytes: number): string => `${bytes / 1024 / 1024} MB`;

const REASONS: Record<Exclude<SkipReason, 'remote'>, string> = {
  missing: 'not found',
  outside: 'outside the document’s folder',
  unsaved: 'the document is not saved yet, so it has no folder',
  unsupported: 'not a PNG, JPEG, GIF, WebP or SVG',
  'too-large': `larger than ${megabytes(MAX_IMAGE_BYTES)}`,
  total: `over the ${megabytes(MAX_TOTAL_BYTES)} total`,
};

/** What the author is told about the images left out, or null when there are none. */
export function skippedMessage(skipped: readonly SkippedImage[]): string | null {
  const local = skipped.filter((image) => image.reason !== 'remote');
  const remote = skipped.length - local.length;
  const parts: string[] = [];
  if (local.length > 0) {
    const named = local.slice(0, 5).map(({ src, reason }) => `${src} (${REASONS[reason as Exclude<SkipReason, 'remote'>]})`);
    if (local.length > 5) named.push(`and ${local.length - 5} more`);
    parts.push(`not embedded: ${named.join(', ')}`);
  }
  if (remote > 0) parts.push(`${remote} remote ${remote === 1 ? 'image stays a link' : 'images stay links'}`);
  return parts.length === 0 ? null : parts.join('; ');
}
