/** @jsxImportSource react */
// A sprout: rendered as HTML on the server, it becomes a live React component
// in the browser. Its props arrive as checked JSON (no functions or secrets).
import { useState } from 'react';
import { sprout } from 'pledgestack/client';

export default sprout('ShareButton', function ShareButton({ title }: { title: string }) {
  const [copied, setCopied] = useState(false);

  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      await navigator.share({ title, url }).catch(() => {});
      return;
    }
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <button type="button" className="share" onClick={share} aria-live="polite">
      {copied ? 'Link copied' : 'Share this post'}
    </button>
  );
});
