# pledgestack-image

React `<Image>` component for PledgeStack with responsive `srcset`, AVIF/WebP sources, blur placeholders and fixed dimensions to prevent layout shift.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

## Install

```bash
pnpm add pledgestack-image react
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```tsx
import { Image } from 'pledgestack-image';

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

Image URLs point at `/_pledge/image?src=...&w=...&q=...&f=...`, which `pledgestack-server` serves.

## License

MIT
