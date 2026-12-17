import type { ChildProcess } from 'node:child_process';

export interface DevRestartContext {
  /** True once the dev server was stopped on purpose. */
  stopped(): boolean;
  /** Spawns a replacement child (and makes it the current one). */
  respawn(): ChildProcess;
  maxRestarts: number;
  /** Shared across generations: how many restarts so far. */
  state: { restarts: number };
  log?: Pick<Console, 'error'>;
}

/**
 * Goal 83: bounded auto-restart if the dev server crashes *after*
 * successfully starting (not during startup, which is handled separately).
 * Exponential backoff (1s, 2s, 4s, ... capped at 30s), gives up after
 * `maxRestarts` so a persistently-crashing binary doesn't restart forever and
 * mask the underlying problem.
 *
 * Every child (the first and each respawn) also gets an 'error' listener: a
 * respawn that fails to launch (ENOENT after the binary was removed, EACCES)
 * is reported and counted as a crash instead of an unhandled 'error' event
 * that takes `pledge dev` down.
 */
export function attachCrashHandler(p: ChildProcess, ctx: DevRestartContext): void {
  const log = ctx.log ?? console;
  let handled = false;
  const down = (why: string) => {
    if (handled || ctx.stopped()) return; // Expected exit via stop().
    handled = true;
    if (ctx.state.restarts >= ctx.maxRestarts) {
      log.error(
        `[pledgepack] dev server ${why} and has exceeded ${ctx.maxRestarts} restart attempts — giving up. ` +
          'Run "pledge dev" directly to see the underlying error.',
      );
      return;
    }
    const delayMs = Math.min(1000 * 2 ** ctx.state.restarts, 30000);
    ctx.state.restarts++;
    log.error(`[pledgepack] dev server ${why} — restarting in ${delayMs}ms (attempt ${ctx.state.restarts}/${ctx.maxRestarts})`);
    setTimeout(() => {
      if (ctx.stopped()) return;
      attachCrashHandler(ctx.respawn(), ctx);
    }, delayMs);
  };
  p.on('exit', (code, signal) => down(`crashed (code=${code ?? 'null'}, signal=${signal ?? 'none'})`));
  p.on('error', (err) => {
    if (ctx.stopped()) return;
    // A child that never launched emits no 'exit': handle it as a crash.
    if (p.pid === undefined) down(`failed to launch (${err.message})`);
    else log.error(`[pledgepack] dev server process error: ${err.message}`);
  });
}
