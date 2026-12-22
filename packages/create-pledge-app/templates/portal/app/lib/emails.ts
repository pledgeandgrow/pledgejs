import { defineEmail } from 'pledgestack/kit';

/** Client invitation. `preview` is the sample data for previews and the snapshot test. */
export const inviteEmail = defineEmail<{ org: string; url: string }>({
  subject: (p) => `You're invited to the ${p.org} client portal`,
  text: (p) => `Join the ${p.org} portal: ${p.url}\n\nThis link expires in 7 days.`,
  preview: { org: 'Acme Corp', url: 'https://portal.example.com/accept-invite?token=sample-token' },
});
