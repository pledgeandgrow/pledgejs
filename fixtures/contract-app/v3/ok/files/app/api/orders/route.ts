export const capabilities = ['db'] as const;

export function GET(): Response {
  return new Response('[]', { headers: { 'content-type': 'application/json' } });
}
