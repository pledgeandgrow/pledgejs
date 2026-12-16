import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createUploader, downloadHandler, findActiveContent, localDiskStorage, memoryStorage, signDownloadUrl, sniffContentType, UploadError, verifyDownloadUrl,
} from './uploads';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const GIF = new TextEncoder().encode('GIF89a....');
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const PDF = new TextEncoder().encode('%PDF-1.7\n...');
const HTML = new TextEncoder().encode('<svg onload=alert(1)>');
const SECRET = 's'.repeat(40);

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('uploads (ROADMAP goal 71)', () => {
  it('sniffs png/jpeg/gif/webp/pdf from magic bytes', () => {
    expect(sniffContentType(PNG)).toBe('image/png');
    expect(sniffContentType(JPEG)).toBe('image/jpeg');
    expect(sniffContentType(GIF)).toBe('image/gif');
    expect(sniffContentType(WEBP)).toBe('image/webp');
    expect(sniffContentType(PDF)).toBe('application/pdf');
    expect(sniffContentType(HTML)).toBeNull();
    expect(sniffContentType(new Uint8Array([0x89, 0x50]))).toBeNull();
  });

  it('enforces size, allowed types and rejects declared-type/extension mismatches', async () => {
    const up = createUploader({ storage: memoryStorage(), maxBytes: 100 });
    await expect(up.accept({ name: 'a.png', type: 'image/png', bytes: new Uint8Array(101).fill(1) })).rejects.toMatchObject({ code: 'too_large', status: 413 });
    await expect(up.accept({ name: 'x.png', type: 'image/png', bytes: HTML })).rejects.toMatchObject({ code: 'unsupported_type' });
    await expect(up.accept({ name: 'x.png', type: 'image/png', bytes: JPEG })).rejects.toMatchObject({ code: 'type_mismatch' });
    await expect(up.accept({ name: 'x.html', type: 'image/png', bytes: PNG })).rejects.toMatchObject({ code: 'type_mismatch' });
    await expect(up.accept({ name: 'x.pdf', bytes: PDF })).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(up.accept({ bytes: new Uint8Array(0) })).rejects.toBeInstanceOf(UploadError);
    const ok = await up.accept(new File([JPEG], 'photo.JPG', { type: 'image/jpeg' }));
    expect(ok.contentType).toBe('image/jpeg');
    expect(ok.key).toMatch(/^[a-f0-9]{32}\.jpg$/);
  });

  it('local disk driver keeps every key inside its root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-up-'));
    dirs.push(root);
    const disk = localDiskStorage(root);
    const up = createUploader({ storage: disk, prefix: 'tenant1/avatars', allow: ['image/png', 'application/pdf'] });
    const stored = await up.accept({ name: 'a.png', bytes: PNG });
    expect(stored.key.startsWith('tenant1/avatars/')).toBe(true);
    expect(readdirSync(join(root, 'tenant1', 'avatars'))).toHaveLength(1);
    expect((await disk.get(stored.key))?.contentType).toBe('image/png');
    for (const bad of ['../etc/passwd.png', '/abs.png', 'a/../../b.png', 'a\\..\\b.png', 'A.png', 'x.html', 'a//b.png']) {
      expect(() => disk.pathFor(bad)).toThrow();
      expect(await disk.get(bad)).toBeNull();
    }
    await expect(disk.put('../x.png', PNG, { contentType: 'image/png' })).rejects.toThrow();
    expect(() => createUploader({ storage: disk, prefix: '../x' })).toThrow();
  });

  it('signs expiring download URLs and rejects tampering or expiry', async () => {
    const storage = memoryStorage();
    const { key } = await createUploader({ storage }).accept({ name: 'a.png', bytes: PNG });
    const now = 1_700_000_000_000;
    const url = signDownloadUrl(key, { secret: SECRET, expiresInSeconds: 60, now });
    expect(url).toMatch(/^\/files\/[a-f0-9]{32}\.png\?exp=\d+&sig=/);
    expect(verifyDownloadUrl(url, { secret: SECRET, now })).toBe(key);
    expect(verifyDownloadUrl(url, { secret: SECRET, now: now + 61_000 })).toBeNull();
    expect(verifyDownloadUrl(url, { secret: 'x'.repeat(40), now })).toBeNull();
    expect(verifyDownloadUrl(url.replace(/exp=(\d+)/, (_, e) => `exp=${Number(e) + 1000}`), { secret: SECRET, now })).toBeNull();
    const otherKey = 'b'.repeat(32) + '.png';
    expect(verifyDownloadUrl(url.replace(key, otherKey), { secret: SECRET, now })).toBeNull();
    expect(() => signDownloadUrl(key, { secret: 'short' })).toThrow(/32/);

    const handler = downloadHandler(storage, { secret: SECRET });
    const fresh = signDownloadUrl(key, { secret: SECRET });
    const res = await handler(new Request(`http://localhost${fresh}`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await handler(new Request(`http://localhost/files/${key}`))).status).toBe(403);
  });
});

describe('upload hardening: active content, scanner, quarantine', () => {
  const enc = (t: string) => new TextEncoder().encode(t);
  const concat = (a: Uint8Array, b: Uint8Array) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

  it('refuses PDFs that run code or carry files, including #xx-escaped names', async () => {
    const up = createUploader({ storage: memoryStorage(), allow: ['application/pdf'] });
    await expect(up.accept({ name: 'a.pdf', bytes: enc('%PDF-1.7\n<< /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>') })).rejects.toMatchObject({ code: 'active_content', status: 415 });
    await expect(up.accept({ name: 'a.pdf', bytes: enc('%PDF-1.7\n<< /S /#4Caunch /F (cmd.exe) >>') })).rejects.toMatchObject({ code: 'active_content' });
    await expect(up.accept({ name: 'a.pdf', bytes: enc('%PDF-1.7\n<< /Type /EmbeddedFile >>') })).rejects.toMatchObject({ code: 'active_content' });
    expect((await up.accept({ name: 'a.pdf', bytes: PDF })).contentType).toBe('application/pdf');
    const lax = createUploader({ storage: memoryStorage(), allow: ['application/pdf'], allowActivePdf: true });
    await expect(lax.accept({ name: 'a.pdf', bytes: enc('%PDF-1.7 /JavaScript') })).resolves.toBeTruthy();
  });

  it('refuses polyglot images carrying HTML, script or PHP', async () => {
    const up = createUploader({ storage: memoryStorage() });
    await expect(up.accept({ name: 'a.png', bytes: concat(PNG, enc('<script>alert(1)</script>')) })).rejects.toMatchObject({ code: 'active_content' });
    await expect(up.accept({ name: 'a.gif', bytes: concat(GIF, enc('<?php system($_GET[0]); ?>')) })).rejects.toMatchObject({ code: 'active_content' });
    expect(findActiveContent(PNG, 'image/png')).toBeNull();
  });

  it('runs the scanner on a quarantined copy, stores only clean files, empties quarantine', async () => {
    const storage = memoryStorage();
    const quarantine = memoryStorage();
    const seen: string[] = [];
    const up = createUploader({
      storage,
      quarantine,
      scan: ({ key, bytes }) => {
        seen.push(key);
        expect(quarantine.objects.has(key)).toBe(true);
        expect(storage.objects.size).toBe(0);
        return bytes.length > 12 ? { clean: false, reason: 'EICAR test signature' } : true;
      },
    });
    await expect(up.accept({ name: 'a.png', bytes: concat(PNG, new Uint8Array(4)) })).rejects.toMatchObject({ code: 'infected', status: 422, message: 'EICAR test signature' });
    expect(storage.objects.size).toBe(0);
    const ok = await up.accept({ name: 'a.png', bytes: PNG });
    expect(storage.objects.has(ok.key)).toBe(true);
    expect(seen.every((k) => k.startsWith('quarantine/'))).toBe(true);
    expect(quarantine.objects.size).toBe(0);
  });

  it('a scanner that throws refuses the file and still empties quarantine', async () => {
    const storage = memoryStorage();
    const quarantine = memoryStorage();
    const up = createUploader({ storage, quarantine, scan: () => { throw new Error('scanner down'); } });
    await expect(up.accept({ name: 'a.png', bytes: PNG })).rejects.toThrow('scanner down');
    expect(storage.objects.size + quarantine.objects.size).toBe(0);
  });
});
