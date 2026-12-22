// Everything the portfolio shows lives here: replace the sample values with
// your own. Links left at example.com are placeholders.

export const profile = {
  name: 'Alex Rivera',
  initials: 'AR',
  tagline: 'Full-stack developer and designer, building fast, accessible and secure web apps.',
  email: 'alex@example.com',
  about: [
    'I build web applications end to end: data model, API, interface and deployment.',
    'This site is built with PledgeStack, so it ships no JavaScript and every page carries a strict Content Security Policy.',
    'Outside work I contribute to open source and teach accessibility workshops.',
  ],
};

export const socials: { label: string; short: string; href: string }[] = [
  { label: 'GitHub', short: 'GH', href: 'https://github.com/your-handle' },
  { label: 'LinkedIn', short: 'in', href: 'https://www.linkedin.com/in/your-handle' },
  { label: 'Email', short: '@', href: `mailto:${profile.email}` },
];

export interface Project {
  title: string;
  summary: string;
  /** Shown as the card's picture; decorative (hidden from screen readers). */
  icon: string;
  tags: string[];
  links: { label: string; href: string }[];
}

export const projects: Project[] = [
  {
    title: 'ShipFaster',
    summary: 'A SaaS starter with sign-in, billing and a customer dashboard, built on PledgeStack.',
    icon: '🚀',
    tags: ['PledgeStack', 'TypeScript', 'Stripe'],
    links: [
      { label: 'Live demo', href: 'https://example.com/shipfaster' },
      { label: 'Source', href: 'https://github.com/your-handle/shipfaster' },
    ],
  },
  {
    title: 'DataFlow',
    summary: 'A real-time analytics dashboard with live updates and accessible charts.',
    icon: '📊',
    tags: ['React', 'WebSocket', 'D3'],
    links: [
      { label: 'Live demo', href: 'https://example.com/dataflow' },
      { label: 'Source', href: 'https://github.com/your-handle/dataflow' },
    ],
  },
  {
    title: 'DesignKit',
    summary: 'An open-source component library: 50+ accessible components with dark mode.',
    icon: '🎨',
    tags: ['React', 'TypeScript', 'a11y'],
    links: [
      { label: 'Docs', href: 'https://example.com/designkit' },
      { label: 'Source', href: 'https://github.com/your-handle/designkit' },
    ],
  },
  {
    title: 'Ledger API',
    summary: 'A typed REST API for double-entry bookkeeping, with validation and an audit trail.',
    icon: '📒',
    tags: ['Node.js', 'PostgreSQL', 'OpenAPI'],
    links: [
      { label: 'Docs', href: 'https://example.com/ledger' },
      { label: 'Source', href: 'https://github.com/your-handle/ledger-api' },
    ],
  },
];

export const skills: { name: string; level: 'Expert' | 'Advanced' | 'Intermediate' }[] = [
  { name: 'TypeScript', level: 'Expert' },
  { name: 'React', level: 'Expert' },
  { name: 'Node.js', level: 'Advanced' },
  { name: 'PostgreSQL', level: 'Advanced' },
  { name: 'Accessibility', level: 'Advanced' },
  { name: 'Docker', level: 'Advanced' },
  { name: 'AWS', level: 'Intermediate' },
  { name: 'Figma', level: 'Intermediate' },
];
