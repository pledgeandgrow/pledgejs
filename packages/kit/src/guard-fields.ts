/**
 * `pledgestack/kit/guard-fields`: the guard of a plain HTML `<form>` as a
 * sprout without React (docs/guides/hardened-forms.md).
 *
 * ```ts
 * // app/login/GuardFields.sprout.ts
 * import { vanillaSprout } from 'pledgestack/sprout';
 * import { guardFields } from 'pledgestack/kit/guard-fields';
 *
 * export default vanillaSprout('GuardFields', guardFields);
 * ```
 *
 * Put `<GuardFields guard={guard} grow="load" />` inside the form. The server
 * writes the signed token, the honeypot and an empty proof-of-work field; in
 * the browser, on submit, it solves the puzzle, waits out the minimum fill
 * time and submits the form again. About 2 KB of JavaScript, no framework.
 *
 * `GuardFields` from `pledgestack/kit/react` does the same as a React
 * component (`attachGuard` is shared by both). This file imports neither
 * React nor Node modules.
 */
// The subpath, not the package index: this file is bundled for the browser
// (also through pledgestack/kit/react), and the index reaches Node modules.
import { html, type SafeHtml } from 'pledgestack-shared/safe-html';
import { GUARD_FIELD, POW_FIELD } from './constants';
import type { FormGuard } from './form-guard';
import { solvePow } from './pow';

/**
 * Solves the guard's puzzle and waits out its minimum fill time, counted from
 * `startedAt` (when the form became live, after the server issued the guard),
 * so a fast person, such as one using a password manager, is never refused
 * as a bot.
 */
export async function readyGuard(guard: FormGuard, startedAt: number, signal?: AbortSignal): Promise<string | undefined> {
  const nonce = guard.difficulty > 0 ? await solvePow(guard.challenge, guard.difficulty, { signal }) : undefined;
  const wait = guard.minFillMs + 100 - (Date.now() - startedAt);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  return nonce;
}

/**
 * Holds `form`'s submit until the guard is ready, writes the puzzle answer
 * into `pow` and submits again (with the same submit button). Returns a
 * function that detaches it.
 */
export function attachGuard(form: HTMLFormElement, pow: HTMLInputElement, guard: FormGuard): () => void {
  const startedAt = Date.now();
  const controller = new AbortController();
  let state: 'idle' | 'solving' | 'ready' = 'idle';
  const onSubmit = (e: SubmitEvent) => {
    if (state === 'ready') return;
    e.preventDefault();
    if (state === 'solving') return;
    state = 'solving';
    const submitter = e.submitter;
    readyGuard(guard, startedAt, controller.signal).then(
      (nonce) => {
        if (nonce) pow.value = nonce;
        state = 'ready';
        form.requestSubmit(submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : undefined);
      },
      () => {
        state = 'idle';
      },
    );
  };
  form.addEventListener('submit', onSubmit);
  return () => {
    controller.abort();
    form.removeEventListener('submit', onSubmit);
  };
}

/** Props of the guard sprout: the guard `issueGuard()` returned (plain JSON). */
export interface GuardFieldsProps {
  guard: FormGuard;
}

/** The guard's hidden fields, as server HTML (same markup as the React `GuardFields`). */
export function guardFieldsHtml(guard: FormGuard): SafeHtml {
  const noscript = guard.difficulty > 0 && !guard.noScript
    ? html`<noscript><p role="alert">This form needs JavaScript to check that you are not a bot. Turn JavaScript on and reload the page.</p></noscript>`
    : '';
  return html`<input type="hidden" name="${GUARD_FIELD}" value="${guard.token}"/><input type="hidden" name="${POW_FIELD}" value=""/><div hidden="" aria-hidden="true"><label>Leave this field empty<input type="text" name="${guard.honeypot}" value="" tabindex="-1" autocomplete="off"/></label></div>${noscript}`;
}

/**
 * The guard as a vanilla sprout definition: pass it to `vanillaSprout()`
 * from `pledgestack/sprout`.
 */
export const guardFields = {
  render({ guard }: GuardFieldsProps): SafeHtml {
    return guardFieldsHtml(guard);
  },
  grow(el: HTMLElement, { guard }: GuardFieldsProps): void {
    const pow = el.querySelector<HTMLInputElement>(`input[name="${POW_FIELD}"]`);
    const form = pow?.form;
    if (!pow || !form) {
      console.error('[pledgestack] GuardFields must be inside a <form>');
      return;
    }
    attachGuard(form, pow, guard);
  },
};
