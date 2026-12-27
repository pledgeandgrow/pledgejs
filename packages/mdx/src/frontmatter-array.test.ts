import { describe, expect, it } from 'vitest';
import { extractFrontmatter } from './index';

/** 2026-12-17 audit: array frontmatter items kept their quotes. */
describe('extractFrontmatter arrays', () => {
  it('strips quotes from items and keeps quoted commas', () => {
    const { frontmatter } = extractFrontmatter(`---\ntags: ["react", 'ts', plain, "a, b", don't]\n---\nbody`);
    expect(frontmatter.tags).toEqual(['react', 'ts', 'plain', 'a, b', "don't"]);
  });
});
