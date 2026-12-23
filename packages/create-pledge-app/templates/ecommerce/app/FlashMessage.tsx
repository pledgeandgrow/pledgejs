import type { Flash } from './lib/flash';

/** What the last form said: announced by screen readers, not by colour alone. */
export function FlashMessage({ flash }: { flash: Flash }) {
  if (flash.error) return <p role="alert" className="notice error">{flash.error}</p>;
  if (flash.ok) return <p role="status" className="notice success">{flash.ok}</p>;
  return null;
}
