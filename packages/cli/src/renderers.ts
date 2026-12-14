// Side-effect import — the React renderer adapter self-registers into the
// globalThis renderer registry on import (getRendererRegistry().register()).
// Bundled into the CLI via the build.mjs alias table so `initRenderer`
// resolves it from this bundle instead of requiring the app to install the
// `pledgestack-renderer-react` package.
import 'pledgestack-renderer-react';

// render: 'html' (pledgestack-html): registered as a factory so `initRenderer`
// finds it in this bundle (its computed import cannot see bundled modules).
import { createHtmlRenderer } from 'pledgestack-html/adapter';
import { registerHtmlRendererFactory } from 'pledgestack-core';

registerHtmlRendererFactory(createHtmlRenderer);
