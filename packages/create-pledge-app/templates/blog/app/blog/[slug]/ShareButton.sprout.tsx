/** @jsxImportSource react */
// A sprout: rendered as HTML on the server, it becomes a live React component
// in the browser. Its props arrive as checked JSON (no functions or secrets).
import { useState } from 'react';
import { sprout } from 'pledgestack/client';

export default sprout('ShareButton', function ShareButton({ title }: { title: string }) {
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState('');

  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      // Cancelling the share sheet rejects: that is not an error.
      await navigator.share({ title, url }).catch(() => {});
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setStatus('Link copied to the clipboard.');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard permission (or an insecure context): show the link instead.
      setStatus(`Copy this link: ${url}`);
    }
  }

  return (
    <>
      <button type="button" className="share" onClick={share}>
        {copied ? 'Link copied' : 'Share this post'}
      </button>
      <p role="status" aria-live="polite" className="share-status">{status}</p>
    </>
  );
});
