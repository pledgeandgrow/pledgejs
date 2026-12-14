import { expect, type Page } from '@playwright/test';
import { generateTOTPCode } from 'pledgestack/auth';
import { demoTotpSecret } from '../app/lib/seed';
import { loadAppEnv } from '../scripts/env.mjs';

const { env } = loadAppEnv();
export const PASSWORD = env.OPS_DEMO_PASSWORD;
const TOTP_SEED = env.OPS_DEMO_TOTP_SEED;

export const ADA = 'ada@ops.example'; // admin
export const GRACE = 'grace@ops.example'; // admin (the second approver)
export const SAM = 'sam@ops.example'; // support
export const VIC = 'vic@ops.example'; // viewer

export async function login(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Codes are single-use and must move forward: wait for a fresh time step per user. */
const lastStep = new Map<string, number>();
export async function totp(email: string): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  while (lastStep.get(email) !== undefined && step <= lastStep.get(email)!) {
    await new Promise((r) => setTimeout(r, 1000));
    step = Math.floor(Date.now() / 30_000);
  }
  lastStep.set(email, step);
  return generateTOTPCode(demoTotpSecret(TOTP_SEED, email), Date.now());
}

/** Completes the step-up page the app redirected to. */
export async function stepUp(page: Page, email: string): Promise<void> {
  await expect(page).toHaveURL(/\/step-up\?next=/);
  await page.getByLabel('Authenticator code').fill(await totp(email));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).not.toHaveURL(/\/step-up/);
}

/** The CSRF token the server rendered into the page (for direct API calls). */
export async function csrfFrom(page: Page): Promise<string> {
  const v = await page.locator('input[name="_csrf"]').first().getAttribute('value');
  expect(v).toBeTruthy();
  return v!;
}
