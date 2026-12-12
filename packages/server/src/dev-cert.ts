/**
 * `pledge dev --https` certificates (ROADMAP-2 goal 121).
 *
 * A self-signed X.509 v3 certificate for the dev server, generated at runtime
 * with `node:crypto` only: no downloads, no `openssl`, no change to any trust
 * store. The browser shows the usual warning for a self-signed certificate
 * the first time (or the test drives it with `ignoreHTTPSErrors`); the point
 * is that the app runs over https in dev, so `Secure` and `__Host-` cookies
 * behave as in production.
 *
 * The key is an ECDSA P-256 key; the certificate is valid for 30 days, for
 * `localhost`, `127.0.0.1`, `::1` and the dev hostname, and is cached under
 * `.pledge/dev-https/` (mode 0600 key) until it is near expiry or the
 * hostnames change.
 */
import { X509Certificate, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';

// ── Minimal DER encoder ─────────────────────────────────────────────────

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function tlv(tag: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
}
const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const explicit = (n: number, body: Buffer) => tlv(0xa0 + n, body);
const octets = (b: Buffer) => tlv(0x04, b);
const bitString = (b: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]));

function integer(b: Buffer): Buffer {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  let body = b.subarray(i);
  if (body[0] & 0x80) body = Buffer.concat([Buffer.from([0]), body]);
  return tlv(0x02, body);
}

function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (const p of parts.slice(2)) {
    const bytes = [p & 0x7f];
    for (let v = Math.floor(p / 128); v > 0; v = Math.floor(v / 128)) bytes.unshift((v & 0x7f) | 0x80);
    out.push(...bytes);
  }
  return tlv(0x06, Buffer.from(out));
}

/** UTCTime (YYMMDDHHMMSSZ) — valid for dates before 2050. */
function utcTime(d: Date): Buffer {
  const p = (n: number) => String(n).padStart(2, '0');
  const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(s, 'ascii'));
}

function ipBytes(ip: string): Buffer {
  if (isIP(ip) === 4) return Buffer.from(ip.split('.').map(Number));
  // IPv6: expand `::` and write 8 groups.
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return Buffer.concat(groups.map((g) => {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(parseInt(g || '0', 16));
    return b;
  }));
}

const OID = {
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
};

export interface DevCertificate {
  /** PEM private key (PKCS#8). */
  key: string;
  /** PEM certificate. */
  cert: string;
  /** Hostnames and IPs the certificate is valid for. */
  hosts: string[];
  notAfter: Date;
}

/** The names every dev certificate covers, plus `hostname`. */
export function devCertHosts(hostname?: string): string[] {
  const hosts = ['localhost', '127.0.0.1', '::1'];
  if (hostname && !hosts.includes(hostname) && hostname !== '0.0.0.0' && hostname !== '::') hosts.push(hostname);
  return hosts;
}

/** Generates a self-signed certificate for `hosts`, valid from now for `days`. */
export function createSelfSignedCertificate(hosts: string[], { days = 30, now = new Date() }: { days?: number; now?: Date } = {}): DevCertificate {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const name = seq(
    set(seq(oid(OID.organization), utf8('PledgeStack dev'))),
    set(seq(oid(OID.commonName), utf8(`PledgeStack dev (${hosts[0]})`))),
  );
  const altNames = seq(...hosts.map((h) => (isIP(h) ? tlv(0x87, ipBytes(h)) : tlv(0x82, Buffer.from(h, 'ascii')))));
  const extensions = seq(
    seq(oid(OID.basicConstraints), bool(true), octets(seq())),
    // digitalSignature (bit 0)
    seq(oid(OID.keyUsage), bool(true), octets(tlv(0x03, Buffer.from([0x07, 0x80])))),
    seq(oid(OID.extKeyUsage), octets(seq(oid(OID.serverAuth)))),
    seq(oid(OID.subjectAltName), octets(altNames)),
  );
  const algorithm = seq(oid(OID.ecdsaWithSha256));
  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    algorithm,
    name,
    seq(utcTime(notBefore), utcTime(notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    explicit(3, extensions),
  );
  const signature = sign('sha256', tbs, privateKey);
  const der = seq(tbs, algorithm, bitString(signature));
  const b64 = der.toString('base64').match(/.{1,64}/g)!.join('\n');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    hosts,
    notAfter,
  };
}

/** True when `cert` covers every host and stays valid for at least a day. */
function usable(certPem: string, keyPem: string, hosts: string[]): boolean {
  try {
    const x = new X509Certificate(certPem);
    if (new Date(x.validTo).getTime() - Date.now() < 24 * 60 * 60 * 1000) return false;
    if (!x.checkPrivateKey(createPrivateKey(keyPem))) return false;
    return hosts.every((h) => (isIP(h) ? x.checkIP(h) : x.checkHost(h)) !== undefined);
  } catch {
    return false;
  }
}

/**
 * The dev server's certificate: reused from `<root>/.pledge/dev-https/` when
 * it is still valid for the hosts, otherwise generated and written there.
 */
export function loadOrCreateDevCertificate(rootDir: string, hostname?: string): DevCertificate & { created: boolean } {
  const hosts = devCertHosts(hostname);
  const dir = join(rootDir, '.pledge', 'dev-https');
  const keyFile = join(dir, 'key.pem');
  const certFile = join(dir, 'cert.pem');
  if (existsSync(keyFile) && existsSync(certFile)) {
    const key = readFileSync(keyFile, 'utf8');
    const cert = readFileSync(certFile, 'utf8');
    if (usable(cert, key, hosts)) return { key, cert, hosts, notAfter: new Date(new X509Certificate(cert).validTo), created: false };
  }
  const fresh = createSelfSignedCertificate(hosts);
  mkdirSync(dir, { recursive: true });
  writeFileSync(keyFile, fresh.key, { mode: 0o600 });
  try {
    chmodSync(keyFile, 0o600);
  } catch {
    // Windows: mode bits are advisory
  }
  writeFileSync(certFile, fresh.cert);
  return { ...fresh, created: true };
}
