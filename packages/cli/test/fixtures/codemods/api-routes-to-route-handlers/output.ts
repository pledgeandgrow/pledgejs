export async function GET(req, res) {
  const { id } = req.searchParams;
  const payload = await req.json();
  res.status(200).json({ id, payload });
}
