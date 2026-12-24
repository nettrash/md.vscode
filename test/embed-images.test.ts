//
//  embed-images.test.ts
//  md.vscode — local images inside the HTML export, and what stays out.
//

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { readLocalAssetWithin, type AssetRead } from '../src/export/asset-reader';
import { embedLocalImages, imageMediaType, skippedMessage } from '../src/export/embed-images';
import { renderBody } from '../src/render/html';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const text = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));
const url = (type: string, data: Uint8Array) => `data:${type};base64,${Buffer.from(data).toString('base64')}`;
const page = (source: string) => renderBody(source, { title: 't', dark: false }).html;

/** A folder in memory that records what is read. */
function shelf(files: Record<string, Uint8Array>) {
  const reads: string[] = [];
  const read = async (name: string, maxBytes: number): Promise<AssetRead> => {
    reads.push(name);
    const data = files[name];
    if (data === undefined) return { kind: 'missing' };
    return data.length > maxBytes ? { kind: 'too-large', size: data.length } : { kind: 'read', data };
  };
  return { read, reads };
}

describe('imageMediaType', () => {
  it('goes by the bytes', () => {
    expect(imageMediaType(PNG)).toBe('image/png');
    expect(imageMediaType(JPEG)).toBe('image/jpeg');
    expect(imageMediaType(text('GIF89a'))).toBe('image/gif');
    expect(imageMediaType(text('RIFF....WEBP'))).toBe('image/webp');
    for (const svg of ['<svg/>', '\ufeff<?xml version="1.0"?>\n<!-- <b> -->\n<!DOCTYPE svg PUBLIC "a" "b">\n<svg xmlns="x">']) {
      expect(imageMediaType(text(svg)), svg).toBe('image/svg+xml');
    }
    for (const other of ['', 'plain', '<html><svg></svg></html>', '<svgx>', '%PDF-1.7']) expect(imageMediaType(text(other)), other).toBeNull();
  });
});

describe('embedLocalImages', () => {
  it('changes the src and nothing else', async () => {
    const html = page('![a > b & "c"](one.png "T") and `<img src="one.png">`\n\n![x](two.png)');
    const { read } = shelf({ 'one.png': PNG, 'two.png': JPEG });
    const result = await embedLocalImages(html, read);
    expect(result.html).toBe(html.replace('src="one.png"', `src="${url('image/png', PNG)}"`).replace('src="two.png"', `src="${url('image/jpeg', JPEG)}"`));
    expect(result.skipped).toEqual([]);
  });

  it('finds the src attribute, not the word in an alt, with > unescaped', async () => {
    const { read } = shelf({ 'a.png': PNG });
    const result = await embedLocalImages('<img alt="x > src=" title=" src=" src="a.png"><img data-src="a.png"><p src="a.png">', read);
    expect(result.html).toBe(`<img alt="x > src=" title=" src=" src="${url('image/png', PNG)}"><img data-src="a.png"><p src="a.png">`);
  });

  it('reads a repeated image once', async () => {
    const { read, reads } = shelf({ 'a.png': PNG });
    const result = await embedLocalImages('<img src="a.png"><img src="./a.png"><img src="a.png?v=2">', read);
    expect(reads).toEqual(['a.png']);
    expect(result.html.split('data:image/png').length - 1).toBe(3);
  });

  it('reads a reference as a browser does', async () => {
    const { read, reads } = shelf({ 'my photo&.png': PNG, '100%.png': PNG, 'é.png': PNG, 's.svg': text('<svg/>') });
    const result = await embedLocalImages('<img src="my%20photo&amp;.png"><img src="100%.png"><img src="é.png"><img src="s.svg#dark">', read);
    expect(reads).toEqual(['my photo&.png', '100%.png', 'é.png', 's.svg']);
    expect(result.skipped).toEqual([]);
    expect(result.html).toContain(`${url('image/svg+xml', text('<svg/>'))}#dark"`);
  });

  it('never asks for what is not beside the document', async () => {
    const { read, reads } = shelf({});
    const sources = ['https://e.com/a.png', '//e.com/a.png', '/etc/a.png', 'file:///a.png', 'C:\\a.png', '\\\\server\\a.png', 'data:image/png;base64,AA', '#x', ''];
    const html = sources.map((src) => `<img src="${src}">`).join('');
    const result = await embedLocalImages(html, read);
    expect(result.html).toBe(html);
    expect(reads).toEqual([]);
    expect(result.skipped.map((s) => s.reason)).toEqual(['remote', 'remote', 'outside', 'outside', 'outside', 'outside']);
  });

  it('holds to both limits, counting an image each time it is written', async () => {
    const { read } = shelf({ 'a.png': PNG, 'b.png': PNG, 'big.png': new Uint8Array(21), 'j.jpg': JPEG });
    const html = '<img src="big.png"><img src="a.png"><img src="a.png"><img src="b.png"><img src="j.jpg"><img src="a.png">';
    const result = await embedLocalImages(html, read, { image: 20, total: 20 });
    expect(result.skipped).toEqual([{ src: 'big.png', reason: 'too-large' }, { src: 'b.png', reason: 'total' }, { src: 'a.png', reason: 'total' }]);
    expect(result.html.split('data:').length - 1).toBe(3);
  });

  it('says what was left out and why', async () => {
    const { read } = shelf({ 'a.txt': text('no') });
    const { skipped } = await embedLocalImages('<img src="a.txt"><img src="gone.png"><img src="gone.png"><img src="http://e.com/a">', read);
    expect(skippedMessage(skipped)).toBe('not embedded: a.txt (not a PNG, JPEG, GIF, WebP or SVG), gone.png (not found); 1 remote image stays a link');
    expect(skippedMessage([])).toBeNull();
    const many = Array.from({ length: 7 }, (_, k) => ({ src: `${k}`, reason: 'missing' as const }));
    expect(skippedMessage(many)).toContain('4 (not found), and 2 more');
  });
});

describe('with files on disk', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('embeds from the document’s folder and nowhere else', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-embed-')));
    roots.push(root);
    const docs = path.join(root, 'docs');
    fs.mkdirSync(path.join(docs, 'img'), { recursive: true });
    fs.writeFileSync(path.join(root, 'secret.png'), PNG);
    fs.writeFileSync(path.join(docs, 'img', 'in side.png'), PNG);
    fs.symlinkSync(path.join(root, 'secret.png'), path.join(docs, 'link.png'));
    const document = path.join(docs, 'n.md');
    const html = page('![a](img/in%20side.png) ![b](../secret.png) ![c](..%2Fsecret.png) ![d](link.png) ![e](img) ![f](gone.png)');
    const result = await embedLocalImages(html, (name, max) => readLocalAssetWithin(name, document, max));
    expect(result.skipped.map((s) => `${s.src} ${s.reason}`)).toEqual([
      '../secret.png outside', '..%2Fsecret.png outside', 'link.png outside', 'img missing', 'gone.png missing',
    ]);
    fs.rmSync(docs, { recursive: true });
    expect(result.html).toContain(`<img src="${url('image/png', PNG)}" alt="a">`);
    expect(await readLocalAssetWithin('../secret.png', document, 1)).toEqual({ kind: 'outside' });
    fs.mkdirSync(docs);
    fs.writeFileSync(path.join(docs, 'a.png'), PNG);
    expect(await readLocalAssetWithin('a.png', document, 7)).toEqual({ kind: 'too-large', size: 8 });
  });
});
