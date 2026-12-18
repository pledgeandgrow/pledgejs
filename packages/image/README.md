# pledgestack-image

React `<Image>` component for PledgeStack with responsive `srcset`, AVIF/WebP sources, blur placeholders and fixed dimensions to prevent layout shift.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/image`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/image`. Requires Node.js >= 20.

## Usage

```tsx
import { Image } from 'pledgestack/image';

export function Hero() {
  return (
    <Image
      src="/photos/sunset.jpg"
      alt="Sunset over mountains"
      width={1920}
      height={1080}
      sizes={[640, 1080, 1920]}
      sizesAttr="100vw"
      priority
    />
  );
}
```

## API

- `Image`: props `src`, `alt`, `width`, `height` (required), `sizes` (widths, default `[640, 750, 828, 1080, 1200, 1920]`), `sizesAttr`, `quality` (default `75`), `formats` (default `['avif', 'webp', 'jpeg']`), `priority`, `loading`, `placeholder` (`'blur' | 'empty'`), `blurDataURL`, `fit`, `className`, `style`.
- Helpers: `generateSrcSet`, `generateSources`, `generateResponsiveSrcSet`, `generateSizesAttr`, `optimizeUrl`, `aspectRatioPadding`, `generateBlurPlaceholder`, `blurPlaceholderStyle`, `cssUrl`, `DEFAULT_SIZES`, `DEFAULT_FORMATS`.

## Notes

Image URLs point at `/_pledge/image?src=...&w=...&q=...&f=...`, which `pledgestack-server` serves: it resizes and converts with [sharp](https://sharp.pixelplumbing.com) when the app has it installed (`pnpm add sharp`), and serves the original file otherwise. Sources are read from `public/` only.

**Static export** (`output: 'export'`): there is no server, so `pledge build` renders every variant the pages reference into `__pledge__/img/<hash>.<ext>` and rewrites the pages to those files. Without sharp, a request for the source's own format points at the original, and AVIF/WebP candidates are left out of `srcset` (the browser then uses the `<img>` fallback); the build prints a warning.

## License

MIT
