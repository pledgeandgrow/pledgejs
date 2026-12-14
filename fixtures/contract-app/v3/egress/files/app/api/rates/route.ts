export const capabilities = ['net:api.rates.example'] as const;

export async function GET(): Promise<Response> {
  const res = await fetch('https://api.rates.example/v1/latest');
  return new Response(String(res.status), { headers: { 'content-type': 'text/plain' } });
}
