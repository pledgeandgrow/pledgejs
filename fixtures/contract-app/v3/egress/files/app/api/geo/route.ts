export const capabilities = ['net:api.geo.example'] as const;

export async function GET(): Promise<Response> {
  const res = await fetch('https://api.geo.example/v2/lookup');
  return new Response(String(res.status), { headers: { 'content-type': 'text/plain' } });
}
