// Vercel serverless version of server.js's /api/transcribe: adds the secret key and forwards to Groq.
// shortcut: Vercel caps request bodies at 4.5MB; the page sends ≤10-minute MP3 chunks (~2.4MB), so it fits.
export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  res.setHeader('access-control-allow-origin', 'https://mohammed-fa.github.io'); // the GitHub Pages copy calls this server
  if (req.method !== 'POST') return res.status(405).end();
  try {
    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + process.env.GROQ_API_KEY, 'content-type': req.headers['content-type'] },
      body: req,
      duplex: 'half',
    });
    res.status(r.status).setHeader('content-type', 'application/json').send(await r.text());
  } catch {
    res.status(502).json({ error: { message: 'ما قدرت أوصل لـ Groq' } });
  }
}
