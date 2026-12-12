import { defineEmail, html, notificationEmail } from '@pledgestack/kit';

/** Sent when an admin invites someone. `preview` is the sample data for /dev/emails. */
export const inviteEmail = defineEmail<{ orgName: string; inviter: string; url: string }>({
  subject: (p) => `${p.inviter} invited you to ${p.orgName}`,
  html: (p) => html`<p>${p.inviter} invited you to join <strong>${p.orgName}</strong>.</p><p><a href="${p.url}">Accept the invitation</a></p>`,
  text: (p) => `${p.inviter} invited you to join ${p.orgName}.\nAccept: ${p.url}`,
  preview: { orgName: 'Acme Corp', inviter: 'Ada Lovelace', url: 'https://admin.example.com/invite/sample-token' },
});

/** Every email the app sends — previewed at /dev/emails in development. */
export const emailTemplates = { invite: inviteEmail, notification: notificationEmail };
