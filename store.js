// Everything stays on this device: songs and playlists in IndexedDB (big files), transcription history in localStorage (small text).
// Same database and keys as before the redesign, so existing songs, playlists and history carry over.
const dbp = new Promise((ok, err) => {
  const r = indexedDB.open('music', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('songs', { keyPath: 'id', autoIncrement: true });
    r.result.createObjectStore('lists', { keyPath: 'id', autoIncrement: true });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => err(r.error);
});

const tx = async (store, fn) => {
  const db = await dbp;
  return new Promise((ok, err) => {
    const t = db.transaction(store, 'readwrite');
    const req = fn(t.objectStore(store));
    t.oncomplete = () => ok(req.result);
    t.onerror = () => err(t.error);
  });
};

export const db = {
  all: (s) => tx(s, (st) => st.getAll()),
  put: (s, v) => tx(s, (st) => st.put(v)),
  del: (s, id) => tx(s, (st) => st.delete(id)),
  clear: (s) => tx(s, (st) => st.clear()),
};

// Each entry: { id, name, text, at, lang?, duration? }; newest first.
export function getHistory() {
  try { return JSON.parse(localStorage.voices || '[]'); } catch { return []; }
}
// false when the browser refused to store it (storage full), so the caller can tell the user
export function setHistory(list) {
  try { localStorage.voices = JSON.stringify(list); return true; } catch { return false; }
}

const urls = new Map();
export function coverUrl(s) {
  if (!s?.cover) return null;
  if (!urls.has(s.id)) urls.set(s.id, URL.createObjectURL(s.cover));
  return urls.get(s.id);
}
export function dropCover(id) {
  if (urls.has(id)) URL.revokeObjectURL(urls.get(id));
  urls.delete(id);
}
