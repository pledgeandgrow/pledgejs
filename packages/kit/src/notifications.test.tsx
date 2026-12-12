import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NotificationBell } from './notification-bell';
import { createNotifications, memoryNotificationStore, type Notification, type NotificationRecipient } from './notifications';
import { definePermissions } from './permissions';
import { tenantScope } from './tenancy';

const acme = tenantScope('acme');
const globex = tenantScope('globex');

const permissions = definePermissions({
  permissions: ['orders.read', 'orders.refund', 'billing.read'],
  roles: { admin: ['*'], support: ['orders.read'], accountant: ['billing.read'] },
});

function setup() {
  let clock = 1_000_000;
  const users: Record<string, NotificationRecipient & { tenant: string }> = {
    ann: { id: 'ann', role: 'admin', email: 'ann@example.com', tenant: 'acme' },
    sam: { id: 'sam', role: 'support', email: 'sam@example.com', tenant: 'acme' },
    cat: { id: 'cat', role: 'accountant', tenant: 'acme' },
    oli: { id: 'oli', role: 'admin', email: 'oli@example.com', tenant: 'acme', emailOptOut: true },
    gus: { id: 'gus', role: 'admin', email: 'gus@example.com', tenant: 'globex' },
  };
  const emails: Array<{ to: string; n: Notification }> = [];
  const store = memoryNotificationStore();
  const notifications = createNotifications({
    store,
    permissions,
    resolveUser: async (tenantId, id) => (users[id]?.tenant === tenantId ? users[id] : null),
    sendEmail: async (to, n) => { emails.push({ to, n }); },
    emailAfterMs: 10 * 60_000,
    now: () => clock,
  });
  return { notifications, users, emails, store, advance: (ms: number) => { clock += ms; } };
}

describe('in-app notifications (ROADMAP-2 goal 169)', () => {
  it('delivery is permission-aware and tenant-scoped', async () => {
    const { notifications } = setup();
    const res = await notifications.notify({
      tenant: acme, to: ['ann', 'sam', 'cat', 'gus', 'nobody'], type: 'order.refund_requested',
      title: 'Refund requested for order 1042', link: '/orders/1042', permission: 'orders.refund',
    });
    // Only ann (admin) holds orders.refund; gus is in another tenant; nobody does not exist.
    expect(res).toEqual({ delivered: ['ann'], skipped: ['sam', 'cat', 'gus', 'nobody'] });
    const broad = await notifications.notify({ tenant: acme, to: ['ann', 'sam', 'cat'], type: 'order.created', title: 'New order', permission: 'orders.read' });
    expect(broad.delivered).toEqual(['ann', 'sam']);
    const all = await notifications.notify({ tenant: acme, to: ['cat', 'cat'], type: 'system.notice', title: 'Maintenance tonight' });
    expect(all.delivered).toEqual(['cat']);
    expect((await notifications.inbox({ user: { id: 'gus' }, tenant: globex })).items).toEqual([]);
    expect((await notifications.inbox({ user: { id: 'ann' }, tenant: acme })).unread).toBe(2);
  });

  it('read state: per user, own notifications only, mark one or all', async () => {
    const { notifications, advance } = setup();
    await notifications.notify({ tenant: acme, to: ['ann', 'sam'], type: 'order.created', title: 'Order A' });
    advance(1000);
    await notifications.notify({ tenant: acme, to: ['ann'], type: 'order.created', title: 'Order B' });
    const ann = { user: { id: 'ann' }, tenant: acme };
    const sam = { user: { id: 'sam' }, tenant: acme };
    const { items, unread } = await notifications.inbox(ann);
    expect(unread).toBe(2);
    expect(items.map((n) => n.title)).toEqual(['Order B', 'Order A']);
    // sam cannot mark ann's notification, nor can ann from another tenant.
    expect(await notifications.markRead(sam, items[0].id)).toBe(false);
    expect(await notifications.markRead({ user: { id: 'ann' }, tenant: globex }, items[0].id)).toBe(false);
    expect((await notifications.inbox(ann)).unread).toBe(2);
    expect(await notifications.markRead(ann, items[0].id)).toBe(true);
    const after = await notifications.inbox(ann);
    expect(after.unread).toBe(1);
    expect(after.items[0].readAt).not.toBeNull();
    expect((await notifications.inbox(ann, { unreadOnly: true })).items.map((n) => n.title)).toEqual(['Order A']);
    expect((await notifications.inbox(sam)).unread).toBe(1);
    expect(await notifications.markAllRead(ann)).toBe(1);
    expect((await notifications.inbox(ann)).unread).toBe(0);
    await expect(notifications.inbox({ user: null, tenant: acme })).rejects.toMatchObject({ status: 401 });
  });

  it('email fallback: unread after the delay, once, never after reading, re-checking permission', async () => {
    const { notifications, emails, users, advance } = setup();
    await notifications.notify({ tenant: acme, to: ['ann', 'sam', 'oli'], type: 'order.created', title: 'Order C', link: '/orders/c', permission: 'orders.read' });
    await notifications.notify({ tenant: acme, to: ['sam'], type: 'order.created', title: 'Order D', permission: 'orders.read' });
    expect(await notifications.sendEmailFallback()).toBe(0); // too early
    const samItems = (await notifications.inbox({ user: { id: 'sam' }, tenant: acme })).items;
    await notifications.markRead({ user: { id: 'sam' }, tenant: acme }, samItems.find((n) => n.title === 'Order D')!.id);
    users.sam.role = 'accountant'; // sam lost orders.read since
    advance(10 * 60_000);
    expect(await notifications.sendEmailFallback()).toBe(1);
    // ann gets it; oli opted out; sam read D and lost access to C.
    expect(emails.map((e) => [e.to, e.n.title, e.n.link])).toEqual([['ann@example.com', 'Order C', '/orders/c']]);
    advance(60 * 60_000);
    expect(await notifications.sendEmailFallback()).toBe(0); // once only
  });

  it('validates input', async () => {
    const { notifications } = setup();
    const base = { tenant: acme, to: ['ann'], type: 'x.y', title: 'T' };
    await expect(notifications.notify({ ...base, link: 'https://evil.example/' })).rejects.toThrow(/same-origin/);
    await expect(notifications.notify({ ...base, link: '//evil.example/' })).rejects.toThrow(/same-origin/);
    await expect(notifications.notify({ ...base, type: 'Bad Type' })).rejects.toThrow(/invalid notification type/);
    await expect(notifications.notify({ ...base, title: '' })).rejects.toThrow(/title/);
    await expect(notifications.notify({ ...base, body: 'x'.repeat(2001) })).rejects.toThrow(/2000/);
    const noPerms = createNotifications({ resolveUser: async () => null });
    await expect(noPerms.notify({ ...base, permission: 'orders.read' })).rejects.toThrow(/needs `permissions`/);
    expect(await noPerms.sendEmailFallback()).toBe(0);
  });

  it('the bell renders unread count, items and no-JS mark-read forms; text is escaped', async () => {
    const store = memoryNotificationStore();
    const n = createNotifications({ store, resolveUser: async (_t, id) => ({ id }) });
    await n.notify({ tenant: acme, to: ['u1'], type: 'x.y', title: '<img src=x onerror=alert(1)>', body: 'Body', link: '/a' });
    const inbox = await n.inbox({ user: { id: 'u1' }, tenant: acme });
    const markup = renderToString(<NotificationBell items={inbox.items} unread={inbox.unread} markReadAction="/api/notifications/read" csrfToken="tok" />);
    expect(markup).toContain('aria-label="Notifications, 1 unread"');
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(markup).not.toContain('<img');
    expect(markup).toContain('action="/api/notifications/read"');
    expect(markup).toContain('name="all" value="1"');
    expect(markup).not.toContain('<script');
    const empty = renderToString(<NotificationBell items={[]} unread={0} markReadAction="/r" csrfToken="t" />);
    expect(empty).toContain('No notifications.');
    expect(empty).toContain('none unread');
  });
});
