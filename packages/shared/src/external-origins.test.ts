/** ROADMAP goal 56: detection of third-party origins in built output. */
import { describe, it, expect } from 'vitest';
import { findExternalOrigins, externalOriginKind } from './external-origins';

const origins = (src: string, kind: 'html' | 'css' | 'js', allow?: string[]) =>
  [...new Set(findExternalOrigins(src, kind, { allow }).map((r) => r.origin))];

describe('goal 56: findExternalOrigins', () => {
  it('flags requesting HTML references', () => {
    const html = `<!doctype html><html><head>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
      <link rel="preconnect" href="https://fonts.gstatic.com">
      <script src="//cdn.example.net/lib.js"></script>
      <meta http-equiv="refresh" content="5; url=https://redirect.example">
      <style>body{background:url("https://img.example/bg.png")}</style>
      </head><body>
      <img src="https://tracker.example/pixel.gif" srcset="/a.png 1x, https://cdn2.example/a@2x.png 2x">
      <iframe src='https://youtube.example/embed/x'></iframe>
      <div style="background-image:url(https://styles.example/x.png)"></div>
      <form action="https://forms.example/submit"></form>
      <script>fetch("https://api.example/v1")</script>
      </body></html>`;
    expect(origins(html, 'html').sort()).toEqual([
      'https://api.example',
      'https://cdn.example.net',
      'https://cdn2.example',
      'https://fonts.googleapis.com',
      'https://fonts.gstatic.com',
      'https://forms.example',
      'https://img.example',
      'https://redirect.example',
      'https://styles.example',
      'https://tracker.example',
      'https://youtube.example',
    ]);
  });

  it('ignores navigation links, metadata links, namespaces and relative URLs', () => {
    const html = `<html xmlns="http://www.w3.org/1999/xhtml"><head>
      <link rel="canonical" href="https://mysite.example/">
      <link rel="stylesheet" href="/_pledge/app.css">
      <script src="/_pledge/client.js"></script></head>
      <body><a href="https://github.com/x">source</a><img src="data:image/png;base64,AAA"><svg xmlns="http://www.w3.org/2000/svg"></svg></body></html>`;
    expect(origins(html, 'html')).toEqual([]);
  });

  it('CSS url() and @import', () => {
    expect(origins(`@import "https://a.example/x.css"; .x{src:url(https://b.example/f.woff2)} .y{background:url(/local.png)}`, 'css'))
      .toEqual(['https://b.example', 'https://a.example']);
  });

  it('JS imports and request APIs — but not plain URL strings', () => {
    const js = `import x from "https://esm.example/x.js";
      const m = await import('https://cdn.example/mod.js');
      fetch(\`https://api.example/data\`);
      navigator.sendBeacon("https://beacon.example/c", d);
      new WebSocket("wss://ws.example/s");
      const msg = "Minified React error; visit https://react.dev/errors/418 for the full message";`;
    expect(origins(js, 'js').sort()).toEqual([
      'https://api.example', 'https://beacon.example', 'https://cdn.example', 'https://esm.example', 'wss://ws.example',
    ]);
  });

  it('allowlisted origins are not reported', () => {
    expect(origins('<script src="https://cdn.mine.example/a.js"></script>', 'html', ['https://cdn.mine.example'])).toEqual([]);
  });

  it('externalOriginKind maps file extensions', () => {
    expect(externalOriginKind('index.html')).toBe('html');
    expect(externalOriginKind('a.css')).toBe('css');
    expect(externalOriginKind('chunk.mjs')).toBe('js');
    expect(externalOriginKind('logo.png')).toBeNull();
  });
});
