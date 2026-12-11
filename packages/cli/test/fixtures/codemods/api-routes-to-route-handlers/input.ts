export default function handler(req, res) {
  const { id } = req.query;
  const payload = req.body;
  res.status(200).json({ id, payload });
}
