import { escapeHtml } from 'pledgestack-shared';

/**
 * The built-in error page. Its texts are escaped here; `devExtra` is markup.
 * `homeLink` is false where the home page would only refuse the visitor again.
 */
export function errorPage(showDetails: boolean, status: number, plainTitle: string, plainMessage: string, devExtra = '', reference?: string, homeLink = true): string {
  const title = escapeHtml(plainTitle);
  const message = escapeHtml(plainMessage);
  const devDetails = showDetails ? `\n    <p class="detail">${message}</p>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0a0a0a; color: #e0e0e0; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    .container { text-align: center; max-width: 600px; padding: 2rem; }
    .status { font-size: 6rem; font-weight: 700; color: #ff4444; line-height: 1; }
    .title { font-size: 1.5rem; margin: 1rem 0; color: #fff; }
    .message { color: #999; font-size: 1rem; margin-bottom: 2rem; }
    .detail { color: #666; font-size: 0.875rem; margin-top: 1rem; padding: 1rem; background: #1a1a1a; border-radius: 8px; text-align: left; white-space: pre-wrap; word-break: break-word; }
    a { color: #3b82f6; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <main class="container">
    <div class="status">${status}</div>
    <h1 class="title">${title}</h1>
    <p class="message">${message}</p>${devDetails}${reference && /^[\w-]{1,128}$/.test(reference) ? `\n    <p class="message">Reference: <code>${reference}</code></p>` : ''}${homeLink ? '\n    <p><a href="/">Go home</a></p>' : ''}
  </main>${devExtra}
</body>
</html>`;
}
