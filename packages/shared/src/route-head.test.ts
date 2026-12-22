import { describe, expect, it, vi } from 'vitest';
import { renderMetadataHeadTags, resolveRouteHead } from './head-tags';

describe('resolveRouteHead: layouts first, then the page', () => {
  const layout = { metadata: { title: 'Admin', description: 'From the layout' }, viewport: { width: 'device-width', themeColor: '#000' } };

  it('a page without metadata takes the layout title and description', async () => {
    const { metadata, viewport } = await resolveRouteHead({}, [layout], {});
    expect(metadata).toMatchObject({ title: 'Admin', description: 'From the layout' });
    expect(viewport).toEqual({ width: 'device-width', themeColor: '#000' });
    expect(renderMetadataHeadTags(metadata, {} as never)).toContain('<title>Admin</title>');
  });

  it('the page wins, field by field, and nested layouts win over the root', async () => {
    const nested = { metadata: { title: 'Docs' } };
    const page = { generateMetadata: (p: Record<string, string>) => ({ title: `Post ${p.id}` }), viewport: { themeColor: '#fff' } };
    expect((await resolveRouteHead({}, [layout, undefined, nested], {})).metadata.title).toBe('Docs');
    const { metadata, viewport } = await resolveRouteHead(page, [layout, nested], { id: '7' });
    expect(metadata).toMatchObject({ title: 'Post 7', description: 'From the layout' });
    expect(viewport).toEqual({ width: 'device-width', themeColor: '#fff' });
  });

  it('a generateMetadata that throws falls back to the static export', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const page = { metadata: { title: 'Static' }, generateMetadata: () => { throw new Error('db down'); } };
    expect((await resolveRouteHead(page, [layout], {})).metadata.title).toBe('Static');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
