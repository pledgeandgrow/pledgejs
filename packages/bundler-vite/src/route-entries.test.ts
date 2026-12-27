import { describe, it, expect } from 'vitest';
import { ENTRY_FILE, isEntrySourceFile } from './route-entries';

describe('route entry file filter (bug 31)', () => {
  it('keeps files whose names merely end in "d.ts" or similar', () => {
    for (const f of ['head.ts', 'feed.ts', 'page.tsx', 'route.mts', 'latest.tsx', 'inspect.ts']) expect(isEntrySourceFile(f)).toBe(true);
  });
  it('drops declarations, tests, specs and stories', () => {
    for (const f of ['env.d.ts', 'x.d.mts', 'page.test.tsx', 'a.spec.ts', 'b.stories.jsx', 'styles.css', 'pagexts']) expect(isEntrySourceFile(f)).toBe(false);
  });
  it('strips only a real extension', () => {
    expect('app/feed.ts'.replace(ENTRY_FILE, '')).toBe('app/feed');
  });
});
