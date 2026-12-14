import { describe, it, expect, beforeEach } from 'vitest';
import { getRendererRegistry, resetRendererRegistry } from 'pledgestack-shared';
import type { RendererAdapter, PledgeConfig } from 'pledgestack-shared';
import { initRenderer, getRenderer } from './renderer-manager';

function stubAdapter(): RendererAdapter {
  return {
    framework: 'react',
    fileExtension: 'tsx',
    handledExtensions: ['tsx'],
    renderToString: async () => '',
    renderToStream: async () => '',
    renderToReadableStream: async () => new ReadableStream(),
    renderNotFound: async () => '',
    generateClientScript: () => '',
  };
}

function configWith(framework: string | undefined): PledgeConfig {
  return { framework } as unknown as PledgeConfig;
}

describe('initRenderer', () => {
  beforeEach(() => {
    resetRendererRegistry();
  });

  it('uses the registered React adapter', async () => {
    getRendererRegistry().register(stubAdapter());
    const adapter = await initRenderer(configWith(undefined));
    expect(adapter.framework).toBe('react');
    expect(getRenderer().framework).toBe('react');
  });

  it.each(['vue', 'solid', 'svelte', 'pledge'])('rejects removed framework %s with a migration message', async (fw) => {
    getRendererRegistry().register(stubAdapter());
    await expect(initRenderer(configWith(fw))).rejects.toThrow(/0\.2\.x|React only|PSX/);
  });
});

describe("initRenderer with render: 'html'", () => {
  beforeEach(() => {
    resetRendererRegistry();
  });

  it('uses the pledgestack-html adapter instead of the registry, then switches back', async () => {
    getRendererRegistry().register(stubAdapter());
    const { isHtmlRenderer } = await import('./renderer-manager');
    const html = await initRenderer({ render: 'html' } as unknown as PledgeConfig);
    expect((html as RendererAdapter & { renderMode?: string }).renderMode).toBe('html');
    expect(getRenderer()).toBe(html);
    expect(isHtmlRenderer()).toBe(true);
    await initRenderer(configWith(undefined));
    expect(isHtmlRenderer()).toBe(false);
    expect((getRenderer() as RendererAdapter & { renderMode?: string }).renderMode).toBeUndefined();
  });
});
