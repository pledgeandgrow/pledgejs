// Side-effect import — the React renderer adapter self-registers into the
// globalThis renderer registry on import (getRendererRegistry().register()).
// Bundled into the CLI via the build.mjs alias table so `initRenderer`
// resolves it from this bundle instead of requiring the app to install the
// `pledgestack-renderer-react` package.
import 'pledgestack-renderer-react';
