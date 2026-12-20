// Serves the site and forwards audio to Groq, so the API key never reaches the browser.
// Run: node --env-file=.env server.js
import http from 'node:http';
import fs from 'node:fs';

const KEY = process.env.GROQ_API_KEY;
if (!KEY) throw new Error('GROQ_API_KEY is missing (put it in .env)');
const PORT = process.env.PORT || 3000;
// whitelist instead of serving the folder, so .env and server.js can never be downloaded
const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/music.html': ['music.html', 'text/html; charset=utf-8'],
  '/history.html': ['history.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript'],
  '/store.js': ['store.js', 'text/javascript'],
  '/player.js': ['player.js', 'text/javascript'],
  '/id3.js': ['id3.js', 'text/javascript'],
  '/split.js': ['split.js', 'text/javascript'],
  '/styles.css': ['styles.css', 'text/css'],
  '/icons.svg': ['icons.svg', 'image/svg+xml'],
  '/sw.js': ['sw.js', 'text/javascript'],
  '/manifest.json': ['manifest.json', 'application/manifest+json'],
  '/web/favicon.png': ['web/favicon.png', 'image/png'],
  '/web/apple-touch-icon.png': ['web/apple-touch-icon.png', 'image/png'],
  '/web/icon-192.png': ['web/icon-192.png', 'image/png'],
  '/web/icon-512.png': ['web/icon-512.png', 'image/png'],
};

http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/api/transcribe') {
    if (!(+req.headers['content-length'] <= 25e6)) return res.writeHead(413).end('{"error":{"message":"الملف كبير"}}');
    try {
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + KEY, 'content-type': req.headers['content-type'] },
        body: req,
        duplex: 'half',
      });
      res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text());
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'ما قدرت أوصل لـ Groq' } }));
    }
    return;
  }
  const f = files[req.url];
  if (!f) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': f[1] }).end(fs.readFileSync(new URL(f[0], import.meta.url)));
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
