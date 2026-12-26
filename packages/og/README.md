# pledgestack-og

Generates OpenGraph images from a JSX tree in PledgeJS routes, plus OG and Twitter Card meta tags.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/og`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/og`. Requires Node.js >= 20.

## Usage

```tsx
// app/api/og/route.tsx
import { ImageResponse } from 'pledgestack/og';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const title = searchParams.get('title') ?? 'PledgeJS';

  return new ImageResponse(
    (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        height: '100%',
        backgroundColor: '#0a0a0a',
        color: '#fff',
        fontSize: 60,
        fontWeight: 700,
      }}>
        {title}
      </div>
    ),
    { width: 1200, height: 630 }
  );
}
```

## API

- `new ImageResponse(element, options?)`: a `Response` subclass that carries the serialized JSX tree. The PledgeJS server renders it to a PNG: a built-in flexbox subset lays the tree out as SVG, and `sharp`, an optional dependency of `pledgestack`, rasterizes it. Without it the server answers `501` with an actionable message. Margins, positioning, gradients, shadows, `flexWrap` and transforms are ignored. Function components are called with their props (no hooks); only inline `data:` images are drawn; custom font bytes are not embedded.
  Options: `width` (default 1200), `height` (default 630), `cacheTtl` in seconds (default 86400), `status`, `headers`, `fonts`.
- `ogMetaTags({ title, description?, url?, image?, siteName?, twitterCard? })`: returns OG and Twitter Card `<meta>` tag strings, with values HTML-escaped.

## Notes

The `ImageResponse` body is serialized JSON marked `X-Pledge-OG-Rendered: false`. Only the PledgeJS server turns it into a PNG. Outside the server, such as in a unit test, check that header instead of expecting PNG bytes.

## License

MIT
