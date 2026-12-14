/** The JSON tree site/scripts/markdown.mjs produces (see its header). */
export type Inline =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'br' };

export type Block =
  | { type: 'heading'; depth: number; id: string; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'code'; lang: string; value: string }
  | { type: 'list'; ordered: boolean; start: number | null; items: Block[][] }
  | { type: 'table'; align: Array<'left' | 'center' | 'right' | null>; head: Inline[][]; rows: Inline[][][] }
  | { type: 'quote'; children: Block[] }
  | { type: 'rule' };

export interface TocEntry {
  depth: number;
  id: string;
  text: string;
}

export interface SitePage {
  route: string;
  source: string;
  section: string;
  title: string;
  blocks: Block[];
  toc: TocEntry[];
}

export interface NavSection {
  section: string;
  items: Array<{ route: string; title: string }>;
}
