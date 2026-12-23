// Everything the landing page says. "Planwise", its plans and its prices are
// made up: replace them with your product, and promise only what it does.
// When you have customers, ask them for quotes and add a section for those.

export const product = {
  name: 'Planwise',
  headline: 'See who works on what, this week and next',
  text: 'Planwise is a shared work calendar for small teams. Everyone sees the plan, and changes it in one place.',
  email: 'hello@example.com',
};

export const features: { title: string; text: string }[] = [
  { title: 'One page per week', text: 'People on the left, days at the top. Nothing to configure before the first plan.' },
  { title: 'Holidays included', text: 'Days off show up in the plan, so nobody is booked while they are away.' },
  { title: 'Changes you can follow', text: 'Every change says who made it and when, and can be undone.' },
  { title: 'Works on a phone', text: 'The plan is readable and editable on a small screen.' },
];

export interface Plan {
  name: string;
  /** Per month; leave it out for a price on request. */
  price?: string;
  points: string[];
  /** The text of the button, and the subject of the email it opens. */
  action: string;
  /** The plan with the filled button. */
  main?: boolean;
}

export const plans: Plan[] = [
  { name: 'Free', price: '$0', points: ['Up to 5 people', 'Four weeks ahead'], action: 'Ask for an account' },
  { name: 'Team', price: '$29', points: ['Up to 50 people', 'A year ahead', 'Export to your calendar'], action: 'Ask for a trial', main: true },
  { name: 'Company', points: ['Any number of people', 'Single sign-on', 'Help with moving your plan'], action: 'Talk to us' },
];

export const questions: { question: string; answer: string }[] = [
  { question: 'Can I change plans later?', answer: 'Yes, at any time. You pay the new price from the next month on.' },
  { question: 'What happens to my data when I leave?', answer: 'You can export it first. We delete it 30 days after your account is closed.' },
  { question: 'How do I pay?', answer: 'By card or by invoice. Write to us if you need something else.' },
];
