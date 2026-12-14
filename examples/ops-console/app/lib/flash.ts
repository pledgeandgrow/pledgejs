import { defineSearchParams, sp } from '@pledgestack/kit';
import { errorMessage } from './respond';

/** Status/error codes the routes put in the URL after a form post. Unknown values are dropped. */
export const Flash = defineSearchParams({
  error: sp.string({ max: 32 }).optional(),
  next: sp.string({ max: 200 }).optional(),
  requested: sp.boolean(),
  decided: sp.boolean(),
  saved: sp.boolean(),
  erased: sp.boolean(),
});

export function flash(searchParams: Record<string, string> | undefined) {
  const f = Flash.parse(searchParams ?? {});
  return { ...f, message: errorMessage(f.error) };
}
