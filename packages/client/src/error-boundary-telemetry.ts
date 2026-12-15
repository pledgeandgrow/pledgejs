/**
 * Error boundary telemetry — client-side HOC for automatic error capture.
 *
 * Server-side counterpart: `safety-net.ts`.
 * Wraps error.tsx boundary components to automatically report errors.
 */

import { useEffect, type ComponentType, type ReactNode } from 'react';
import { createElement } from 'react';
import { redactPii } from 'pledgestack-shared';

export interface ErrorTelemetryContext {
  route?: string;
  userId?: string;
  componentStack?: string;
  [key: string]: unknown;
}

export interface ErrorBoundaryTelemetryConfig {
  endpoint?: string;
  /**
   * ROADMAP goal 59: consent check evaluated per report. Nothing is sent to
   * `endpoint` unless this returns true.
   */
  consent?: () => boolean;
  sanitizeStacks: boolean;
  sampleRate: number;
}

let config: ErrorBoundaryTelemetryConfig = {
  sanitizeStacks: true,
  sampleRate: 1.0,
};

export function configureErrorTelemetry(cfg: Partial<ErrorBoundaryTelemetryConfig>): void {
  config = { ...config, ...cfg };
}

function sanitizeStack(stack: string): string {
  // Keep each frame's function name, drop its file path and position.
  return stack
    .split('\n')
    .map((line) => {
      const frame = /^\s*at\s+(?:(.+?)\s+\()?.*?\)?\s*$/.exec(line);
      if (frame && /^\s*at\s/.test(line)) return `    at ${frame[1] ?? '<anonymous>'}`;
      return line.replace(/file:\/\/\S+/g, '[file]').replace(/https?:\/\/\S+/g, '[url]');
    })
    .join('\n');
}

/**
 * Reports an error to the configured endpoint — only with `consent()`
 * returning true (ROADMAP goal 59). `pii()` values are redacted (goal 60).
 */
export async function reportErrorTelemetry(error: Error, context?: ErrorTelemetryContext): Promise<void> {
  if (Math.random() > config.sampleRate) return;

  const report: Record<string, unknown> = {
    name: error.name,
    message: error.message,
    stack: config.sanitizeStacks ? sanitizeStack(error.stack ?? '') : error.stack,
    timestamp: new Date().toISOString(),
    route: context?.route ?? (typeof window !== 'undefined' ? window.location.pathname : undefined),
  };

  if (context) {
    for (const [key, value] of Object.entries(context)) {
      if (!['route'].includes(key)) report[key] = value;
    }
  }

  let allowed = false;
  try {
    allowed = config.consent?.() === true;
  } catch {
    allowed = false;
  }
  if (config.endpoint && allowed) {
    try {
      // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: endpoint is the app's telemetry config, set by the developer
      await fetch(config.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // ROADMAP goal 60: pii()-marked context values never leave the browser.
        body: JSON.stringify(redactPii(report)),
      });
    } catch {
      // Silently fail
    }
  }
}

/**
 * Higher-order component that wraps an error boundary with telemetry.
 * Automatically reports errors on mount.
 */
export function withErrorTelemetry<P extends Record<string, unknown>>(
  ErrorComponent: ComponentType<P & { error: Error; reset: () => void }>,
): ComponentType<P & { error: Error; reset: () => void }> {
  function WrappedComponent(props: P & { error: Error; reset: () => void }) {
    useEffect(() => {
      reportErrorTelemetry(props.error, {
        route: typeof window !== 'undefined' ? window.location.pathname : undefined,
      });
    }, [props.error]);

    return createElement(ErrorComponent, props) as ReactNode;
  }

  WrappedComponent.displayName = `withErrorTelemetry(${ErrorComponent.displayName ?? ErrorComponent.name ?? 'ErrorComponent'})`;
  return WrappedComponent;
}
