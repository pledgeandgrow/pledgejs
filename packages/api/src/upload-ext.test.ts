import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleUpload } from './upload';

/** 2026-12-17 audit: the stored extension follows the verified type. */
describe('handleUpload: stored extension', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pledge-upload-ext-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('<script>alert(1)</script>')]);

  function req(name: string, type: string, body: Buffer = png): Request {
    const fd = new FormData();
    fd.append('file', new File([body], name, { type }));
    return new Request('http://localhost/upload', { method: 'POST', body: fd });
  }

  it('an "image" named x.html is stored as .png, not .html', async () => {
    for (const uniqueNames of [true, false]) {
      const [r] = await handleUpload(req('x.html', 'image/png'), { uploadDir: dir, allowedTypes: ['image/png'], uniqueNames });
      expect(r!.filename.endsWith('.png'), r!.filename).toBe(true);
    }
  });

  it('keeps a matching extension (jpeg/jpg) and refuses active extensions for unchecked types', async () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const [r] = await handleUpload(req('photo.JPEG', 'image/jpeg', jpg), { uploadDir: dir });
    expect(r!.filename.endsWith('.jpeg')).toBe(true);
    await expect(handleUpload(req('page.html', 'application/octet-stream', Buffer.from('x')), { uploadDir: dir })).rejects.toThrow(
      /not allowed/,
    );
  });
});

/** PJK-2 / PJK-17: default allow-list, sniffed types, no overwrites. */
describe('handleUpload: verified types and safe writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pledge-upload-type-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

  function req(name: string, type: string, body: Buffer): Request {
    const fd = new FormData();
    fd.append('file', new File([body], name, { type }));
    return new Request('http://localhost/upload', { method: 'POST', body: fd });
  }

  it('refuses SVG, text and CSV unless explicitly allowed', async () => {
    await expect(handleUpload(req('a.svg', 'image/svg+xml', svg), { uploadDir: dir })).rejects.toThrow(/not allowed/);
    await expect(handleUpload(req('a.txt', 'text/plain', Buffer.from('hi')), { uploadDir: dir })).rejects.toThrow(/not allowed/);
    await expect(handleUpload(req('a.csv', 'text/csv', Buffer.from('a,b')), { uploadDir: dir })).rejects.toThrow(/not allowed/);
    const [r] = await handleUpload(req('a.svg', 'image/svg+xml', svg), { uploadDir: dir, allowedTypes: ['image/svg+xml'] });
    expect(r!.filename.endsWith('.svg')).toBe(true);
  });

  it('records the sniffed type, not the client claim', async () => {
    const [r] = await handleUpload(req('x.txt', 'text/plain', png), { uploadDir: dir });
    expect(r!.mimeType).toBe('image/png');
    expect(r!.filename.endsWith('.png')).toBe(true);
  });

  it('cannot smuggle SVG through an allowed type', async () => {
    // Claimed as an allowed image type, but the bytes are markup.
    await expect(handleUpload(req('a.png', 'image/png', svg), { uploadDir: dir })).rejects.toThrow(/does not match/);
  });

  it('stores explicitly allowed unchecked types without an extension', async () => {
    for (const uniqueNames of [true, false]) {
      const [r] = await handleUpload(req('evil.html.zip', 'application/zip', Buffer.from('PK')), {
        uploadDir: dir,
        allowedTypes: ['application/zip'],
        uniqueNames,
      });
      expect(r!.filename.includes('.'), r!.filename).toBe(false);
    }
  });

  it('never overwrites an existing file with uniqueNames: false', async () => {
    const own = mkdtempSync(join(tmpdir(), 'pledge-upload-wx-'));
    try {
      const [a] = await handleUpload(req('same.png', 'image/png', png), { uploadDir: own, uniqueNames: false });
      const [b] = await handleUpload(req('same.png', 'image/png', png), { uploadDir: own, uniqueNames: false });
      expect(a!.filename).toBe('same.png');
      expect(b!.filename).not.toBe('same.png');
      expect(b!.filename.endsWith('.png')).toBe(true);
      expect(readdirSync(own).sort()).toEqual([a!.filename, b!.filename].sort());
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  });
});
