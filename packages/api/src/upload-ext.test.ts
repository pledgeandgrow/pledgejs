import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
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
