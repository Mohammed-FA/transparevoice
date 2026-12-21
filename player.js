// One <audio> element for the whole app, so music keeps playing between pages, in the background and on the lock screen.
// No Web Audio graph on purpose: routing through it stops playback when an iPhone locks.
import { coverUrl } from './store.js';

export const audio = document.getElementById('audio');
export const state = { shuffle: localStorage.shuffle === '1', repeat: localStorage.repeat || 'off', rate: 1, sleepAt: 0, sleepEnd: false };
// iOS ignores audio.volume (hardware buttons only), so the volume slider is shown only where it works
export const volumeWorks = (() => { const a = new Audio(); a.volume = 0.5; return a.volume === 0.5; })();

let queue = [], original = null, i = -1, listener = () => {};
export const subscribe = (fn) => (listener = fn);
export const current = () => queue[i] ?? null;
export const getQueue = () => ({ queue, index: i });
const emit = () => listener();

const shuffled = (a) => {
  for (let j = a.length - 1; j > 0; j--) { const r = (Math.random() * (j + 1)) | 0; [a[j], a[r]] = [a[r], a[j]]; }
  return a;
};

function load(k, play = true) {
  i = k;
  const s = queue[i];
  if (audio.src) URL.revokeObjectURL(audio.src);
  audio.src = URL.createObjectURL(s.blob);
  audio.playbackRate = audio.defaultPlaybackRate = state.rate;
  localStorage.lastSong = s.id;
  if (play) audio.play().catch(() => {});
  setMetadata(s);
  bindControls();
  emit();
}

export function playList(list, k = 0, shuffle = state.shuffle) {
  if (!list.length) return;
  state.shuffle = shuffle;
  localStorage.shuffle = shuffle ? '1' : '0';
  queue = list.slice();
  original = null;
  if (shuffle) {
    original = queue.slice();
    const [first] = queue.splice(Math.max(0, k), 1);
    queue = [first, ...shuffled(queue)];
    k = 0;
  }
  load(Math.max(0, k));
}

export function toggleShuffle() {
  const s = current();
  state.shuffle = !state.shuffle;
  localStorage.shuffle = state.shuffle ? '1' : '0';
  if (s && state.shuffle) { original = queue.slice(); queue = [s, ...shuffled(queue.filter((x) => x !== s))]; i = 0; }
  else if (s && original) { queue = original; original = null; i = Math.max(0, queue.indexOf(s)); }
  emit();
}

export function cycleRepeat() {
  state.repeat = { off: 'all', all: 'one', one: 'off' }[state.repeat] || 'off';
  localStorage.repeat = state.repeat;
  emit();
}

export function toggle() {
  if (!current()) return;
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}

export function next(auto = false) {
  if (!queue.length) return;
  if (auto && state.repeat === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); return; }
  if (i + 1 < queue.length) load(i + 1);
  else if (state.repeat === 'all') load(0);
  else emit(); // end of the queue
}

export function prev() {
  if (audio.currentTime > 3 || (i <= 0 && state.repeat !== 'all')) { audio.currentTime = 0; return; }
  load(i > 0 ? i - 1 : queue.length - 1);
}

export const jump = (k) => load(k);

export function removeAt(k) {
  const s = queue[k];
  queue.splice(k, 1);
  if (original) original = original.filter((x) => x !== s);
  if (!queue.length) return stop();
  if (k < i) i--;
  else if (k === i) return load(Math.min(i, queue.length - 1), !audio.paused);
  emit();
}

// a song deleted from the library leaves the queue too
export function forget(id) {
  for (let k = queue.length - 1; k >= 0; k--) if (queue[k].id === id) removeAt(k);
}

export function stop() {
  audio.pause();
  if (audio.src) URL.revokeObjectURL(audio.src);
  audio.removeAttribute('src');
  audio.load();
  queue = []; original = null; i = -1;
  emit();
}

export function setRate(r) {
  state.rate = r;
  audio.playbackRate = audio.defaultPlaybackRate = r;
  emit();
}

// minutes, 'end' (stop after this song) or 0 (off). Checked on timeupdate because timers sleep while the phone is locked.
export function setSleep(min) {
  state.sleepEnd = min === 'end';
  state.sleepAt = typeof min === 'number' && min > 0 ? Date.now() + min * 60000 : 0;
  emit();
}

audio.addEventListener('ended', () => {
  if (state.sleepEnd) { state.sleepEnd = false; emit(); return; }
  next(true);
});
audio.addEventListener('timeupdate', () => {
  if (state.sleepAt && Date.now() >= state.sleepAt) { state.sleepAt = 0; audio.pause(); emit(); }
  try {
    if (audio.duration) navigator.mediaSession?.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, audio.duration) });
  } catch {}
});
for (const e of ['play', 'pause']) audio.addEventListener(e, () => {
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
  if (e === 'play') bindControls(); // iOS can drop the buttons after a pause; give them back every time playback starts
  emit();
});

// lock screen and Control Center
function setMetadata(s) {
  if (!('mediaSession' in navigator)) return;
  const art = coverUrl(s);
  navigator.mediaSession.metadata = new MediaMetadata({
    title: s.name,
    artist: s.artist || 'VoiceMix',
    album: s.album || '',
    artwork: [art ? { src: art } : { src: 'web/icon-512.png', sizes: '512x512', type: 'image/png' }],
  });
}
const handlers = {
  play: () => audio.play().catch(() => {}),
  pause: () => audio.pause(),
  previoustrack: prev,
  nexttrack: () => next(),
  seekto: (d) => { audio.currentTime = d.seekTime; },
  // no 10-second skip: with these set iOS shows skip buttons instead of previous / next
  seekbackward: null,
  seekforward: null,
};
// iOS ignores handlers registered before anything has played, so this runs again on every play and track change
function bindControls() {
  for (const [k, f] of Object.entries(handlers)) try { navigator.mediaSession?.setActionHandler(k, f); } catch {}
}
bindControls();
