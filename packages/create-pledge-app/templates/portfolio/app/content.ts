// Everything the portfolio shows. The person and the projects are made up:
// replace them with your own. Links with example.com or your-handle are
// placeholders.

export const profile = {
  name: 'Alex Rivera',
  initials: 'AR',
  /** Also for search engines. */
  jobTitle: 'Web developer',
  tagline: 'Web developer. I build fast, accessible web apps.',
  email: 'alex@example.com',
  about: [
    'I build web applications end to end: data model, API, interface and deployment.',
    'This page is plain HTML with a strict Content Security Policy. It sends no JavaScript.',
  ],
  contact: 'Do you have a project or a question? Write me an email.',
};

export const socials: { label: string; href: string }[] = [
  { label: 'GitHub', href: 'https://github.com/your-handle' },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/your-handle' },
];

export interface Project {
  title: string;
  /** What it does, for whom, and what you did. */
  summary: string;
  tags: string[];
  links: { label: string; href: string }[];
}

export const projects: Project[] = [
  {
    title: 'Garden planner',
    summary: 'A calendar that says what to sow and when. I designed and built it alone.',
    tags: ['TypeScript', 'React', 'SQLite'],
    links: [
      { label: 'Website', href: 'https://example.com/garden' },
      { label: 'Source', href: 'https://github.com/your-handle/garden' },
    ],
  },
  {
    title: 'Ticket desk',
    summary: 'A shared inbox for a small support team, with a full history of every request.',
    tags: ['PledgeStack', 'PostgreSQL'],
    links: [{ label: 'Case study', href: 'https://example.com/ticket-desk' }],
  },
  {
    title: 'Ledger API',
    summary: 'A typed REST API for double-entry bookkeeping, with validation and an audit trail.',
    tags: ['Node.js', 'PostgreSQL', 'OpenAPI'],
    links: [{ label: 'Source', href: 'https://github.com/your-handle/ledger-api' }],
  },
];

export const skills = ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'Accessibility', 'Docker'];
