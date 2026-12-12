/**
 * In-app notifications (ROADMAP-2 goal 169): a bell with read state, an
 * email fallback for notifications left unread, and permission-aware
 * delivery.
 *
 * - `notify()` delivers only to users of the tenant who hold the
 *   notification's permission (checked with the app's `definePermissions`);
 *   the others are reported as skipped, never silently sent.
 * - Read state belongs to the recipient: a user can only list and mark
 *   their own notifications, inside their own tenant.
 * - `sendEmailFallback()` (run it from a scheduled job) emails what stayed
 *   unread for `emailAfterMs`, once, after re-checking the permission: a
 *   user who lost access since does not get the email.
 * - Links are same-origin paths only.
 */

import { randomUUID } from 'node:crypto';
import { defineEmail, html } from './email';
import { UnauthorizedError, type Actor, type Permissions } from './permissions';
import type { TenantScope } from './tenancy';

export interface Notification {
  id: string;
  tenantId: string;
  userId: string;
  type: string;
  title: string;
  body?: string;
  /** Same-origin path, e.g. `/orders/o_1`. */
  link?: string;
  /** Permission the recipient must hold (re-checked before the email fallback). */
  permission?: string;
  createdAt: number;
  readAt: number | null;
  emailedAt: number | null;
}

export interface NotificationStore {
  add(n: Notification): Promise<void>;
  /** Newest first. */
  list(tenantId: string, userId: string, opts?: { unreadOnly?: boolean; limit?: number }): Promise<Notification[]>;
  unreadCount(tenantId: string, userId: string): Promise<number>;
  /** Marks one of this user's notifications read; false when it is not theirs (or unknown). */
  markRead(tenantId: string, userId: string, id: string, now: number): Promise<boolean>;
  markAllRead(tenantId: string, userId: string, now: number): Promise<number>;
  /** Unread, not yet emailed, created at or before `before`. */
  dueForEmail(before: number, limit: number): Promise<Notification[]>;
  markEmailed(id: string, now: number): Promise<void>;
}

export function memoryNotificationStore(max = 10_000): NotificationStore & { readonly all: Notification[] } {
  const all: Notification[] = [];
  const mine = (t: string, u: string) => all.filter((n) => n.tenantId === t && n.userId === u);
  return {
    all,
    async add(n) {
      all.push({ ...n });
      if (all.length > max) all.splice(0, all.length - max);
    },
    async list(t, u, opts = {}) {
      return mine(t, u).filter((n) => !opts.unreadOnly || n.readAt === null)
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, opts.limit ?? 50).map((n) => ({ ...n }));
    },
    async unreadCount(t, u) { return mine(t, u).filter((n) => n.readAt === null).length; },
    async markRead(t, u, id, now) {
      const n = all.find((x) => x.id === id && x.tenantId === t && x.userId === u);
      if (!n) return false;
      n.readAt ??= now;
      return true;
    },
    async markAllRead(t, u, now) {
      let count = 0;
      for (const n of mine(t, u)) if (n.readAt === null) { n.readAt = now; count++; }
      return count;
    },
    async dueForEmail(before, limit) {
      return all.filter((n) => n.readAt === null && n.emailedAt === null && n.createdAt <= before).slice(0, limit).map((n) => ({ ...n }));
    },
    async markEmailed(id, now) {
      const n = all.find((x) => x.id === id);
      if (n) n.emailedAt = now;
    },
  };
}

/** A recipient as the app knows them. */
export interface NotificationRecipient extends Actor {
  id: string;
  email?: string;
  /** The user turned email fallback off. */
  emailOptOut?: boolean;
}

export interface NotificationsOptions<P extends string> {
  store?: NotificationStore;
  /** Looks a user up inside a tenant; null when they are not a member. */
  resolveUser: (tenantId: string, userId: string) => Promise<NotificationRecipient | null>;
  permissions?: Permissions<P>;
  /** Sends the fallback email (e.g. through `createMailer`). */
  sendEmail?: (to: string, notification: Notification) => Promise<void>;
  /** Unread for this long → email (default 15 minutes). */
  emailAfterMs?: number;
  now?: () => number;
}

export interface NotifyInput<P extends string> {
  tenant: TenantScope;
  /** Recipient user ids. */
  to: readonly string[];
  type: string;
  title: string;
  body?: string;
  link?: string;
  /** Only users holding this permission receive it. */
  permission?: P;
}

const TYPE_RE = /^[a-z][a-z0-9_.-]{0,63}$/;

function assertLink(link: string | undefined): void {
  if (link === undefined) return;
  if (!link.startsWith('/') || link.startsWith('//') || link.includes('\\') || [...link].some((c) => c.charCodeAt(0) <= 0x20) || link.length > 2048) {
    throw new Error('notification links must be same-origin paths such as "/orders/123"');
  }
}

/** Who is reading: the signed-in user and their tenant. */
export interface NotificationReader {
  user: { id?: string } | null | undefined;
  tenant: TenantScope | undefined;
}

export function createNotifications<P extends string = string>(options: NotificationsOptions<P>) {
  const store = options.store ?? memoryNotificationStore();
  const now = options.now ?? Date.now;
  const emailAfter = options.emailAfterMs ?? 15 * 60_000;

  const allowed = (user: NotificationRecipient, permission: string | undefined) =>
    !permission || !options.permissions || options.permissions.can(user, permission as P);

  const reader = (r: NotificationReader): { tenantId: string; userId: string } => {
    if (!r.user?.id || !r.tenant) throw new UnauthorizedError();
    return { tenantId: r.tenant.tenantId, userId: r.user.id };
  };

  return {
    store,
    /** Delivers to every listed user who belongs to the tenant and holds the permission. */
    async notify(input: NotifyInput<P>): Promise<{ delivered: string[]; skipped: string[] }> {
      if (!TYPE_RE.test(input.type)) throw new Error(`invalid notification type ${JSON.stringify(input.type)}`);
      if (!input.title || input.title.length > 200) throw new Error('a notification needs a title of at most 200 characters');
      if (input.body !== undefined && input.body.length > 2000) throw new Error('notification body is limited to 2000 characters');
      assertLink(input.link);
      if (input.permission && !options.permissions) throw new Error('notify: a permission needs `permissions` in createNotifications');
      const delivered: string[] = [];
      const skipped: string[] = [];
      for (const userId of [...new Set(input.to)]) {
        const user = await options.resolveUser(input.tenant.tenantId, userId);
        if (!user || !allowed(user, input.permission)) {
          skipped.push(userId);
          continue;
        }
        await store.add({
          id: `ntf_${randomUUID()}`, tenantId: input.tenant.tenantId, userId, type: input.type, title: input.title,
          ...(input.body !== undefined ? { body: input.body } : {}), ...(input.link !== undefined ? { link: input.link } : {}),
          ...(input.permission ? { permission: input.permission } : {}), createdAt: now(), readAt: null, emailedAt: null,
        });
        delivered.push(userId);
      }
      return { delivered, skipped };
    },
    /** The bell's data for the signed-in user. */
    async inbox(r: NotificationReader, opts: { unreadOnly?: boolean; limit?: number } = {}) {
      const { tenantId, userId } = reader(r);
      const [items, unread] = await Promise.all([store.list(tenantId, userId, opts), store.unreadCount(tenantId, userId)]);
      return { items, unread };
    },
    async markRead(r: NotificationReader, id: string): Promise<boolean> {
      const { tenantId, userId } = reader(r);
      return store.markRead(tenantId, userId, id, now());
    },
    async markAllRead(r: NotificationReader): Promise<number> {
      const { tenantId, userId } = reader(r);
      return store.markAllRead(tenantId, userId, now());
    },
    /** Emails notifications still unread after `emailAfterMs` (once each); returns how many were sent. */
    async sendEmailFallback(limit = 200): Promise<number> {
      if (!options.sendEmail) return 0;
      let sent = 0;
      for (const n of await store.dueForEmail(now() - emailAfter, limit)) {
        const user = await options.resolveUser(n.tenantId, n.userId);
        // Mark first: a crash after sending must not send it twice.
        await store.markEmailed(n.id, now());
        if (!user?.email || user.emailOptOut || !allowed(user, n.permission)) continue;
        await options.sendEmail(user.email, n);
        sent++;
      }
      return sent;
    },
  };
}

export type Notifications = ReturnType<typeof createNotifications>;

/**
 * The email-fallback template: `createMailer({ templates: { notification: notificationEmail } })`
 * and `sendEmail: (to, n) => mailer.email('notification', to, { appName, title: n.title, body: n.body, url })`.
 */
export const notificationEmail = defineEmail<{ appName: string; title: string; body?: string; url?: string }>({
  subject: (p) => `${p.appName}: ${p.title}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
  text: (p) => [p.title, ...(p.body ? [p.body] : []), ...(p.url ? [`Open: ${p.url}`] : []), '', `You received this because a notification in ${p.appName} stayed unread.`].join('\n'),
  // Each piece goes through the escaping `html` tag on its own (nesting would escape the inner markup).
  html: (p) => [
    html`<h1 style="font-size:18px">${p.title}</h1>`,
    p.body ? html`<p>${p.body}</p>` : '',
    p.url && /^https?:\/\//.test(p.url) ? html`<p><a href="${p.url}">Open in ${p.appName}</a></p>` : '',
    html`<p style="color:#666;font-size:12px">You received this because a notification in ${p.appName} stayed unread.</p>`,
  ].join(''),
  preview: { appName: 'Acme Admin', title: 'Refund requested for order 1042', body: 'Sam asked for a refund of €49.90.', url: 'https://admin.example.com/orders/1042' },
});
