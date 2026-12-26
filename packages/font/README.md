# pledgestack-font

Builds font loading markup for PledgeJS: Google Fonts links or local `@font-face` rules, `font-display`, preload tags and size-adjusted fallbacks.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/font`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/font`. Requires Node.js >= 20.

## Usage

```ts
import { resolveFont } from 'pledgestack/font';

const inter = resolveFont({ family: 'Inter', src: 'Inter', weights: [400, 700] });

inter.preloadLinks; // ['<link rel="preconnect" ...>', ..., '<link href="https://fonts.googleapis.com/css2?..." rel="stylesheet">']
inter.fontFamily;   // "'Inter', system-ui, sans-serif"
```

## API

- `resolveFont(config)` returns `{ fontFamily, preloadLinks, fontFaceCSS, fallbackStack }`. `preloadLinks` are HTML strings.
- `FontConfig`: `family`, `src`, `weights` (default `[400, 700]`), `styles` (default `['normal']`), `display` (default `'swap'`), `subsets` (default `['latin']`; accepted but not used in the output yet), `preload` (default `true`), `fallback` (default `['system-ui', 'sans-serif']`), `fallbackMetrics`.
- `generateOptimizedFontCSS(config, metrics?)`, `calculateSizeAdjust(metrics, fallbackName)`, `getFontMetrics(family)` (built-in numbers for common system fonts such as Arial and Georgia, otherwise `undefined`): fallback `@font-face` rules with `size-adjust` to reduce layout shift.
- `fontVarName(family)`: a CSS custom property name for a family.

## Notes

A `src` that does not start with `/`, `.` or `http` is treated as a Google Fonts family name (note that this loads the font from Google).

To self-host, put the file in `public/` and pass its path, such as `src: '/fonts/Inter.woff2'`, or pass an `https://` URL. `resolveFont` emits one `@font-face` rule per weight and style, all pointing at that file, which suits variable fonts. For one file per weight, use the `{weight}` and `{style}` placeholders: `src: '/fonts/lato-{weight}-{style}.woff2'`. Relative paths, `http://` URLs and sources containing quotes, parentheses or spaces throw. The default CSP allows fonts only from your own origin (`font-src 'self' data:`), so a font on another host also needs that host added to the CSP.

## License

MIT
