import { createEdgeHandler } from 'pledgestack-server';
import type { PledgeConfig } from 'pledgestack-shared';
import { createEdgeConfig, type EdgeBundleConfig } from './index';

export { createEdgeConfig, type EdgeBundleConfig };

/**
 * Request handler for a Vercel Edge Function. Nothing in PledgeJS creates
 * that function: `pledge deploy --target vercel` publishes the static site.
 */

export function createVercelEdgeHandler(options: { config: PledgeConfig }) {
  const edgeHandler = createEdgeHandler({ config: options.config });

  return async function handler(request: Request): Promise<Response> {
    return edgeHandler(request);
  };
}

export function getVercelEdgeConfig(): EdgeBundleConfig {
  return createEdgeConfig('vercel');
}
