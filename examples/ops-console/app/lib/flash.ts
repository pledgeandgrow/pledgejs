import { defineSearchParams, sp, type InferSearchParams } from 'pledgestack/kit';
import { errorMessage } from './respond';

/** Status/error codes the routes put in the URL after a form post: the `input.searchParams` of the pages that show them. */
export const Flash = defineSearchParams({
  error: sp.string({ max: 32 }).optional(),
  next: sp.string({ max: 200 }).optional(),
  requested: sp.boolean(),
  decided: sp.boolean(),
  saved: sp.boolean(),
  erased: sp.boolean(),
});

export function flash(sent: InferSearchParams<typeof Flash.spec>) {
  return { ...sent, message: errorMessage(sent.error) };
}
