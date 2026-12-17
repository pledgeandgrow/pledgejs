/**
 * Notification bell (ROADMAP-2 goal 169). Server-rendered with no client
 * JS: a `<details>` disclosure, and plain form posts to mark items read.
 */

// The browser-safe module, not the package index (which pulls in Node-only code).
import { maskCsrfToken } from 'pledgestack-shared/pledge';
import type { Notification } from './notifications';

export interface NotificationBellProps {
  items: readonly Notification[];
  unread: number;
  /** POST target that marks one (`id`) or all (`all=1`) notifications read. */
  markReadAction: string;
  csrfToken: string;
}

export function NotificationBell({ items, unread, markReadAction, csrfToken }: NotificationBellProps) {
  const label = unread === 0 ? 'Notifications, none unread' : `Notifications, ${unread} unread`;
  return (
    <details className="pledge-bell">
      <summary aria-label={label}>
        <span aria-hidden="true">🔔</span>
        {unread > 0 && <span className="pledge-bell-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
      </summary>
      <div className="pledge-bell-panel">
        {items.length === 0 ? <p>No notifications.</p> : (
          <ul>
            {items.map((n) => (
              <li key={n.id} data-unread={n.readAt === null ? 'true' : 'false'}>
                {n.link ? <a href={n.link}>{n.title}</a> : <strong>{n.title}</strong>}
                {n.body && <p>{n.body}</p>}
                {n.readAt === null && (
                  <form method="post" action={markReadAction}>
                    <input type="hidden" name="_csrf" value={maskCsrfToken(csrfToken)} />
                    <input type="hidden" name="id" value={n.id} />
                    <button type="submit" aria-label={`Mark "${n.title}" as read`}>Mark read</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {unread > 0 && (
          <form method="post" action={markReadAction}>
            <input type="hidden" name="_csrf" value={maskCsrfToken(csrfToken)} />
            <input type="hidden" name="all" value="1" />
            <button type="submit">Mark all read</button>
          </form>
        )}
      </div>
    </details>
  );
}
