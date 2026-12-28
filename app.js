// VoiceMix: one page app (hash routes) so the music player keeps playing while moving between pages.
import { splitAudio, encodeMp3 } from './split.js';
import { readId3 } from './id3.js';
import { db, getHistory, setHistory, coverUrl, dropCover } from './store.js';
import * as P from './player.js';

const VERSION = '2.0';
const $ = (id) => document.getElementById(id);
const lang = () => (localStorage.lang === 'en' ? 'en' : 'ar');
const t = (ar, en) => (lang() === 'en' ? en : ar);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// icons point at the sprite put into the page at start, so drawing a page never fetches anything
const ic = (name, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const locale = () => (lang() === 'en' ? 'en' : 'ar-u-nu-latn');
const fmtTime = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};
const fmtSize = (b) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : b < 1e9 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e9).toFixed(2)} GB`);
const fmtDate = (iso) => new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
const langName = (v) => ({ ar: 'العربية', en: 'English', '': t('تلقائي', 'Auto') })[v ?? ''] ?? '';
const plural = (n, ar, en) => t(`${n} ${ar}`, `${n} ${en}${n === 1 ? '' : 's'}`);

/* ---------- state ---------- */
const S = {
  songs: [], lists: [], hist: getHistory(), loaded: false,
  musicQ: '', musicSort: localStorage.musicSort || 'date', musicTab: 'songs',
  histQ: '', histSort: 'new',
};
const TX = { files: [], lang: localStorage.txLang ?? 'ar', state: 'idle', stage: '', parts: [], text: '', error: '', ctl: null, t0: 0, took: 0, entryId: null };
const REC = { state: 'idle', ms: 0, since: 0 };
const song = (id) => S.songs.find((s) => s.id === +id);
// long-press selection: kind is 'song' or 'hist'; ctx is the song list it started in
const SEL = { kind: null, ids: new Set(), ctx: '' };
const isSel = (kind, id) => SEL.kind === kind && SEL.ids.has(+id);
const exitSel = () => { SEL.kind = null; SEL.ids = new Set(); SEL.ctx = ''; };
let swipeDir = null;

/* ---------- theme and language ---------- */
const mq = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const m = localStorage.theme || 'system';
  const dark = m === 'dark' || (m === 'system' && mq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = dark ? '#100D1C' : '#F7F5FC';
}
function applyLang() {
  document.documentElement.lang = lang();
  document.documentElement.dir = lang() === 'en' ? 'ltr' : 'rtl';
}
mq.addEventListener('change', () => { applyTheme(); render(); });

/* ---------- small UI pieces ---------- */
const head = (title, { back, actions = '' } = {}) => `<header class="topbar">
  ${back ? `<a class="iconbtn" href="${back}" aria-label="${t('رجوع', 'Back')}">${ic('chevron-left', 'flip')}</a>` : ''}
  <h1 class="truncate">${title}</h1>${actions ? `<div class="actions">${actions}</div>` : ''}</header>`;

const cover = (s, size = '') => {
  const u = coverUrl(s);
  return `<span class="cover ${size}">${u ? `<img src="${u}" alt="" loading="lazy">` : ic('music')}</span>`;
};

const empty = (icon, title, text = '', extra = '') => `<div class="empty"><span class="badge-icon">${ic(icon)}</span><strong>${title}</strong>${text ? `<span class="small">${text}</span>` : ''}${extra}</div>`;

const seg = (act, items, value, label) => `<div class="seg" role="group" aria-label="${esc(label)}">${items
  .map(([v, l, icon]) => `<button type="button" data-act="${act}" data-v="${esc(v)}" aria-pressed="${value === v}">${icon ? ic(icon, 'xs') : value === v ? ic('check', 'xs') : ''}${l}</button>`)
  .join('')}</div>`;

const searchBox = (id, value, placeholder) => `<label class="search">${ic('search', 'sm')}<span class="sr-only">${esc(placeholder)}</span>
  <input id="${id}" type="search" value="${esc(value)}" placeholder="${esc(placeholder)}" data-input="${id}" autocomplete="off" enterkeyhint="search"></label>`;

function songRow(s, ctx, extra = '') {
  const playing = P.current()?.id === s.id;
  const sub = [s.artist, s.duration ? fmtTime(s.duration) : ''].filter(Boolean).join(' · ') || t('أغنية محلية', 'Local song');
  return `<div class="row ${playing ? 'playing' : ''} ${isSel('song', s.id) ? 'selected' : ''}" data-sel="song" data-id="${s.id}" data-ctx="${esc(ctx)}">
    <span class="sel-check" aria-hidden="true">${ic('check', 'xs')}</span>
    <button class="row-hit" data-act="playIn" data-ctx="${esc(ctx)}" data-id="${s.id}" aria-label="${t('تشغيل', 'Play')} ${esc(s.name)}">
      ${cover(s)}<span class="main"><span class="title">${esc(s.name)}</span><span class="sub">${playing && !P.audio.paused ? `${ic('audio-lines', 'xs')} ` : ''}${esc(sub)}</span></span></button>
    ${extra}
    <button class="iconbtn fav ${s.fav ? 'on' : ''}" data-act="fav" data-id="${s.id}" aria-pressed="${!!s.fav}" aria-label="${t('المفضلة', 'Favorite')}">${ic('heart', s.fav ? 'fill' : '')}</button>
    <button class="iconbtn" data-act="songMenu" data-id="${s.id}" data-ctx="${esc(ctx)}" aria-label="${t('خيارات', 'Options')}">${ic('ellipsis-vertical')}</button>
  </div>`;
}

function histRow(h) {
  const meta = [fmtDate(h.at), h.duration ? fmtTime(h.duration) : '', h.lang !== undefined ? langName(h.lang) : ''].filter(Boolean).join(' · ');
  return `<div class="row ${isSel('hist', h.id) ? 'selected' : ''}" data-sel="hist" data-id="${h.id}">
    <span class="sel-check" aria-hidden="true">${ic('check', 'xs')}</span>
    <a class="row-hit" href="#/history/${h.id}"><span class="badge-icon">${ic('file-text')}</span>
      <span class="main"><span class="title">${esc(h.name || t('فويس', 'Voice note'))}</span><span class="sub">${esc(meta)}</span><span class="snippet">${esc(h.text.slice(0, 160) || t('(ما في كلام)', '(no speech)'))}</span></span></a>
    <button class="iconbtn" data-act="histMenu" data-id="${h.id}" aria-label="${t('خيارات', 'Options')}">${ic('ellipsis-vertical')}</button>
  </div>`;
}

/* ---------- lists of songs ---------- */
function musicList() {
  const q = S.musicQ.trim().toLowerCase();
  const list = S.songs.filter((s) => !q || [s.name, s.artist, s.album].some((x) => x?.toLowerCase().includes(q)));
  return S.musicSort === 'name'
    ? list.sort((a, b) => a.name.localeCompare(b.name, locale()))
    : list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0) || b.id - a.id);
}
// ctx says which list a row belongs to, so tapping a song queues the rest of that same list
function listFor(ctx) {
  if (ctx === 'all') return musicList();
  if (ctx === 'fav') return S.songs.filter((s) => s.fav);
  if (ctx === 'recent') return [...S.songs].sort((a, b) => b.id - a.id);
  const k = ctx.indexOf(':'), kind = ctx.slice(0, k), v = ctx.slice(k + 1);
  if (kind === 'pl') return (S.lists.find((l) => l.id === +v)?.songIds ?? []).map(song).filter(Boolean);
  if (kind === 'album') return S.songs.filter((s) => s.album === v);
  if (kind === 'artist') return S.songs.filter((s) => s.artist === v);
  return [];
}
function groups(key) {
  const q = S.musicQ.trim().toLowerCase(), m = new Map();
  for (const s of S.songs) if (s[key] && (!q || s[key].toLowerCase().includes(q))) m.set(s[key], [...(m.get(s[key]) || []), s]);
  return [...m].sort((a, b) => a[0].localeCompare(b[0], locale()));
}

/* ---------- pages ---------- */
function home() {
  const cur = P.current() || song(localStorage.lastSong);
  const playing = P.current() && !P.audio.paused;
  const recent = S.hist.slice(0, 3);
  const online = navigator.onLine;
  return `<header class="topbar">
      <div class="brand">${ic('audio-lines', 'lg')}<span>VoiceMix</span></div>
      <span class="chip ${online ? 'ok' : 'off'}">${ic(online ? 'wifi' : 'wifi-off', 'xs')}${online ? t('متصل', 'Online') : t('بدون إنترنت', 'Offline')}</span>
    </header>
    <h2 style="font:700 28px/36px var(--font)">${t('مرحباً بك', 'Welcome')}</h2>
    <p class="muted" style="margin:4px 0 16px">${t('حوّل صوتك إلى نص واستمتع بموسيقاك، حتى بدون إنترنت.', 'Turn your voice into text and enjoy your music, even offline.')}</p>
    <a class="hero" href="#/transcribe">
      <div><h2>${t('تحويل الصوت لنص', 'Audio to text')}</h2><p>${t('ارفع ملف صوت أو فيديو، وخذ النص خلال ثوانٍ', 'Upload audio or video and get the text in seconds')}</p></div>
      <span class="hero-art">${ic('mic')}</span>
    </a>
    <div class="row-2 mt">
      <a class="btn" href="#/record">${ic('mic', 'sm')}${t('تسجيل صوتي', 'Record')}</a>
      <label class="btn" for="filePick" tabindex="0" data-key-click>${ic('upload', 'sm')}${t('استيراد ملف', 'Import file')}</label>
    </div>
    <div class="tiles four mt">
      <a class="tile" href="#/music">${ic('music')}<span>${t('أغانيي', 'My music')}</span><span class="count">${plural(S.songs.length, 'أغنية', 'song')}</span></a>
      <a class="tile" href="#/favorites">${ic('heart')}<span>${t('المفضلة', 'Favorites')}</span><span class="count">${plural(S.songs.filter((s) => s.fav).length, 'أغنية', 'song')}</span></a>
      <a class="tile" href="#/playlists">${ic('list-music')}<span>${t('قوائم التشغيل', 'Playlists')}</span><span class="count">${plural(S.lists.length, 'قائمة', 'playlist')}</span></a>
      <a class="tile" href="#/history">${ic('history')}<span>${t('السجل', 'History')}</span><span class="count">${plural(S.hist.length, 'نص', 'transcript')}</span></a>
    </div>
    ${cur ? `<div class="section-title"><span>${playing ? t('يعمل الآن', 'Now playing') : t('آخر تشغيل', 'Last played')}</span></div>
      <div class="row ${playing ? 'playing' : ''}">
        <button class="row-hit" data-act="${P.current() ? 'openPlayer' : 'resume'}" data-id="${cur.id}">${cover(cur)}<span class="main"><span class="title">${esc(cur.name)}</span><span class="sub">${esc(cur.artist || t('أغنية محلية', 'Local song'))}</span></span></button>
        <button class="iconbtn" data-act="${P.current() ? 'toggle' : 'resume'}" data-id="${cur.id}" aria-label="${playing ? t('إيقاف مؤقت', 'Pause') : t('تشغيل', 'Play')}">${ic(playing ? 'pause' : 'play', 'fill')}</button>
      </div>` : ''}
    <div class="section-title"><span>${t('آخر التحويلات', 'Recent transcripts')}</span>${S.hist.length ? `<a href="#/history">${t('عرض الكل', 'See all')}</a>` : ''}</div>
    ${recent.length ? `<div class="rows">${recent.map(histRow).join('')}</div>` : empty('file-text', t('لسا ما في تحويلات', 'No transcripts yet'), t('النصوص اللي بتحوّلها بتطلع هون', 'Your transcripts will show up here'))}`;
}

const langSeg = () => `<div><span class="label">${t('لغة الكلام', 'Spoken language')}</span>${seg('txLang', [['ar', 'العربية'], ['en', 'English'], ['', t('تلقائي', 'Auto')]], TX.lang, t('لغة الكلام', 'Spoken language'))}</div>`;
const offlineNote = () => (navigator.onLine ? '' : `<div class="notice">${ic('wifi-off', 'sm')}<span>${t('التحويل لنص بيحتاج إنترنت لأنه بيتم عبر Groq. وصّل النت وجرّب. الأغاني بتشتغل عادي بدون نت.', 'Transcription needs internet (it runs on Groq). Connect and try again. Music still plays offline.')}</span></div>`);
const txName = () => (TX.files.length === 1 ? TX.files[0].name : plural(TX.files.length, 'ملفات', 'file'));
const fileRow = (name, size, duration, type, i) => `<div class="row"><span class="badge-icon">${ic(/^video\//.test(type) ? 'file-audio' : 'audio-lines')}</span>
  <span class="main"><span class="title">${esc(name)}</span><span class="sub ltr" style="text-align:start">${fmtSize(size)}${duration ? ` · ${fmtTime(duration)}` : ''}</span></span>
  ${i === undefined ? '' : `<button class="iconbtn" data-act="txRemove" data-i="${i}" aria-label="${t('إزالة الملف', 'Remove file')}">${ic('x')}</button>`}</div>`;
const partsDuration = (f) => TX.parts.reduce((s, p) => s + (!f || p.file === f ? p.sec : 0), 0);

function transcribe() {
  const h = head(t('تحويل الصوت لنص', 'Audio to text'), { back: '#/' });
  if (TX.state === 'working') return h + working();
  if (TX.state === 'done') return h + result();
  if (!TX.files.length) {
    const bars = [14, 26, 40, 22, 54, 34, 18, 0, 0, 0, 18, 34, 54, 22, 40, 26, 14].map((v) => `<i style="height:${v}px;${v ? '' : 'visibility:hidden'}"></i>`).join('');
    return `${h}<section class="card drop stack" data-drop>
        <div class="mic-art"><div class="bars">${bars}</div><span class="bubble">${ic('mic')}</span></div>
        <h2>${t('ارفع ملفات صوتية أو مرئية', 'Upload audio or video files')}<br><span class="muted small">${t('أو سجّل مباشرة', 'or record directly')}</span></h2>
        <label class="btn block" for="filePick" tabindex="0" data-key-click>${ic('upload', 'sm')}${t('اختيار ملفات', 'Choose files')} <span class="hint">${t('(صوت / فيديو)', '(audio / video)')}</span></label>
        <a class="btn block" href="#/record">${ic('mic', 'sm')}${t('تسجيل صوتي', 'Record voice')}</a>
        <p class="caption muted ltr">MP3 · WAV · M4A · MP4 · WEBM · OGG · OPUS</p>
      </section>
      <div class="stack mt">${langSeg()}${offlineNote()}</div>`;
  }
  return `${h}<div class="stack">${TX.files.map((f, i) => fileRow(f.name, f.size, partsDuration(f), f.type, i)).join('')}${langSeg()}
    ${TX.state === 'error' ? `<div class="notice error" role="alert">${ic('info', 'sm')}<span>${esc(TX.error)}</span></div>` : ''}
    ${offlineNote()}
    <button class="btn primary block" data-act="txStart" ${navigator.onLine ? '' : 'disabled'}>${ic(TX.state === 'error' ? 'rotate-ccw' : 'audio-lines', 'sm')}${TX.state === 'error' ? t('إعادة المحاولة', 'Try again') : t('بدء التحويل', 'Start transcribing')}</button></div>`;
}

function working() {
  const n = TX.parts.length, done = TX.parts.filter((p) => p.state === 'done').length;
  const indet = n <= 1, pct = n ? Math.round((done / n) * 100) : 0;
  const step = (k, label) => {
    const cur = TX.stage === 'decode' ? 0 : 1;
    const cls = k < cur ? 'done' : k === cur ? 'now' : '';
    return `<li class="${cls}"><span class="dot">${k < cur ? ic('check', 'xs') : ''}</span>${label}</li>`;
  };
  return `<div class="processing">
    <div class="ring ${indet ? 'spin' : ''}" style="--p:${indet ? 28 : pct}" role="progressbar" aria-valuemin="0" aria-valuemax="100" ${indet ? '' : `aria-valuenow="${pct}"`}>
      ${indet ? ic('audio-lines') : `<span class="pct ltr">${pct}%</span>`}</div>
    <p class="muted" role="status">${TX.stage === 'decode' ? t('عم يقرأ الصوت...', 'Reading the audio...') : t('جاري تحويل الصوت إلى نص...', 'Turning speech into text...')}</p>
    <div style="width:100%">${fileRow(txName(), TX.files.reduce((s, f) => s + f.size, 0), partsDuration(), TX.files[0].type)}</div>
    <ul class="steps">${step(0, t('تحليل الصوت', 'Analyzing audio'))}${step(1, t('التعرف على الكلام', 'Recognizing speech') + (n > 1 ? ` <span class="ltr">(${done}/${n})</span>` : ''))}${step(2, t('تحويل إلى نص', 'Building the text'))}</ul>
    ${n > 1 ? `<div class="parts ltr" aria-label="${t('الأجزاء', 'Parts')}">${TX.parts.map((p, k) => `<span class="${p.state}">${k + 1}</span>`).join('')}</div>` : ''}
    <button class="btn block" data-act="txCancel">${ic('x', 'sm')}${t('إلغاء', 'Cancel')}</button></div>`;
}

function result() {
  return `<div class="success"><span class="seal">${ic('file-text', 'lg')}</span>
      <h2>${ic('check', 'sm')}${t('تم التحويل بنجاح', 'Transcription complete')}</h2>
      <p class="muted small">${esc(txName())} · ${fmtTime(partsDuration())} · ${t(`خلص خلال ${TX.took.toFixed(1)} ثانية`, `done in ${TX.took.toFixed(1)}s`)}</p></div>
    <label class="label" for="txText">${t('النص (فيك تعدّله)', 'Text (you can edit it)')}</label>
    <textarea id="txText" class="textarea" dir="auto" data-input="txText" data-change="txSave">${esc(TX.text)}</textarea>
    <div class="actions3">
      <button class="action" data-act="copy" data-src="tx">${ic('copy')}${t('نسخ', 'Copy')}</button>
      <button class="action" data-act="download" data-src="tx">${ic('download')}${t('تحميل TXT', 'Download TXT')}</button>
      <button class="action" data-act="share" data-src="tx">${ic('share-2')}${t('مشاركة', 'Share')}</button>
    </div>
    <button class="btn block" data-act="txNew">${ic('plus', 'sm')}${t('تحويل جديد', 'New transcription')}</button>
    <p class="caption muted center mt">${t('انحفظ النص بالسجل على هالجهاز.', 'Saved to history on this device.')}</p>`;
}

function record() {
  const st = REC.state;
  const label = { idle: t('جاهز للتسجيل', 'Ready to record'), recording: t('عم يسجّل... احكِ براحتك', 'Recording... take your time'), paused: t('متوقف مؤقتاً', 'Paused') }[st];
  const controls = st === 'idle'
    ? `<button class="round big" data-act="recStart" aria-label="${t('ابدأ التسجيل', 'Start recording')}">${ic('mic')}</button>`
    : `<button class="round" data-act="recCancel" aria-label="${t('إلغاء', 'Cancel')}">${ic('trash-2')}</button>
       <button class="round big ${st === 'recording' ? 'rec-on' : ''}" data-act="recStop" aria-label="${t('إنهاء وتحويل', 'Finish and transcribe')}">${ic('square', 'fill')}</button>
       <button class="round" data-act="${st === 'recording' ? 'recPause' : 'recResume'}" aria-label="${st === 'recording' ? t('إيقاف مؤقت', 'Pause') : t('استئناف', 'Resume')}">${ic(st === 'recording' ? 'pause' : 'play', 'fill')}</button>`;
  return `${head(t('تسجيل صوتي', 'Voice recording'), { back: '#/transcribe' })}
    <section class="card rec-stage">
      <canvas id="wave" class="wave" aria-hidden="true"></canvas>
      <div id="recTime" class="rec-time ltr">${fmtTime(recElapsed() / 1000)}</div>
      <p class="muted" role="status">${label}</p>
      <div class="rec-controls">${controls}</div>
      ${st === 'idle' ? '' : `<p class="caption muted">${t('المربع: إنهاء وتحويل لنص', 'Square: finish and transcribe')}</p>`}
    </section>
    <div class="stack mt">${langSeg()}${offlineNote()}
    <p class="caption muted center">${t('لما تنهي التسجيل بيتحول لنص تلقائياً وبينحفظ بالسجل.', 'When you finish, the recording is transcribed and saved to history.')}</p></div>`;
}

function history() {
  const q = S.histQ.trim().toLowerCase();
  const list = S.hist.filter((h) => !q || (h.name || '').toLowerCase().includes(q) || h.text.toLowerCase().includes(q))
    .sort((a, b) => (S.histSort === 'new' ? -1 : 1) * (new Date(a.at) - new Date(b.at)));
  const body = !S.hist.length
    ? empty('history', t('لسا ما في تحويلات', 'No transcripts yet'), t('النصوص اللي بتحوّلها بتنحفظ هون على جهازك.', 'Transcripts you make are saved here on this device.'), `<a class="btn primary" href="#/transcribe">${ic('audio-lines', 'sm')}${t('حوّل أول ملف', 'Transcribe a file')}</a>`)
    : list.length ? `<div class="rows">${list.map(histRow).join('')}</div>` : empty('search', t('ما في نتائج', 'No results'), t('جرّب كلمة تانية', 'Try another word'));
  return `${head(t('سجل التحويلات', 'Transcript history'))}
    ${searchBox('histQ', S.histQ, t('ابحث بالعنوان أو النص...', 'Search title or text...'))}
    <div class="mt">${seg('histSort', [['new', t('الأحدث', 'Newest')], ['old', t('الأقدم', 'Oldest')]], S.histSort, t('الترتيب', 'Sort'))}</div>
    <div class="mt">${body}</div>`;
}

function historyItem(id) {
  const h = S.hist.find((x) => x.id === +id);
  if (!h) return head(t('السجل', 'History'), { back: '#/history' }) + empty('file-text', t('هالنص مش موجود', 'Transcript not found'));
  const meta = [fmtDate(h.at), h.duration ? fmtTime(h.duration) : '', h.lang !== undefined ? langName(h.lang) : ''].filter(Boolean).join(' · ');
  return `${head(esc(h.name || t('فويس', 'Voice note')), { back: '#/history', actions: `<button class="iconbtn" data-act="histDelete" data-id="${h.id}" aria-label="${t('حذف', 'Delete')}">${ic('trash-2')}</button>` })}
    <p class="muted small" style="margin-bottom:12px">${esc(meta)}</p>
    <textarea id="histText" class="textarea" dir="auto" data-input="histText" data-change="histSave" data-id="${h.id}" aria-label="${t('النص', 'Text')}">${esc(h.text)}</textarea>
    <div class="actions3">
      <button class="action" data-act="copy" data-src="h:${h.id}">${ic('copy')}${t('نسخ', 'Copy')}</button>
      <button class="action" data-act="download" data-src="h:${h.id}">${ic('download')}${t('تحميل TXT', 'Download TXT')}</button>
      <button class="action" data-act="share" data-src="h:${h.id}">${ic('share-2')}${t('مشاركة', 'Share')}</button>
    </div>`;
}

function music() {
  const addBtn = `<label class="iconbtn" for="songPick" tabindex="0" data-key-click aria-label="${t('إضافة أغاني', 'Add songs')}">${ic('plus')}</label>`;
  const favs = S.songs.filter((s) => s.fav).length;
  let body;
  if (!S.songs.length) {
    body = empty('music', t('لسا ما ضفت أغاني', 'No songs yet'), t('الأغاني بتنحفظ على جهازك وبتشتغل بدون إنترنت. فيك تختار ملفات صوت أو فيديو.', 'Songs are stored on this device and play offline. Audio or video files both work.'),
      `<label class="btn primary" for="songPick" tabindex="0" data-key-click>${ic('plus', 'sm')}${t('ضيف أغاني', 'Add songs')}</label>`);
  } else if (S.musicTab === 'songs') {
    const list = musicList();
    body = list.length
      ? `<div class="toolbar" style="margin:0 0 12px"><button class="btn sm primary" data-act="playAll" data-ctx="all">${ic('play', 'xs fill')}${t('تشغيل الكل', 'Play all')}</button><button class="btn sm" data-act="shuffleAll" data-ctx="all">${ic('shuffle', 'xs')}${t('عشوائي', 'Shuffle')}</button></div>
         <div class="rows">${list.map((s) => songRow(s, 'all')).join('')}</div>`
      : empty('search', t('ما في نتائج', 'No results'));
  } else {
    const key = S.musicTab === 'albums' ? 'album' : 'artist';
    const g = groups(key);
    const href = (name) => `#/music/${key}/${encodeURIComponent(name)}`;
    body = !g.length
      ? empty(key === 'album' ? 'disc-3' : 'user', key === 'album' ? t('ما في ألبومات', 'No albums') : t('ما في فنانين', 'No artists'), t('اسم الألبوم والفنان بيطلعوا من معلومات ملف الأغنية (MP3) إذا موجودة.', 'Album and artist come from the song file\'s tags (MP3), when present.'))
      : key === 'album'
        ? `<div class="albums">${g.map(([name, list]) => `<a class="album" href="${href(name)}">${cover(list.find(coverUrl) || list[0])}<span class="title">${esc(name)}</span><span class="sub">${plural(list.length, 'أغنية', 'song')}</span></a>`).join('')}</div>`
        : `<div class="rows">${g.map(([name, list]) => `<div class="row"><a class="row-hit" href="${href(name)}"><span class="badge-icon">${ic('user')}</span><span class="main"><span class="title">${esc(name)}</span><span class="sub">${plural(list.length, 'أغنية', 'song')}</span></span>${ic('chevron-right', 'sm flip')}</a></div>`).join('')}</div>`;
  }
  return `${head(t('أغانيي', 'My music'), { actions: addBtn })}
    <div class="row-2">
      <a class="btn" href="#/favorites">${ic('heart', 'sm')}${t('المفضلة', 'Favorites')} <span class="hint ltr">${favs}</span></a>
      <a class="btn" href="#/playlists">${ic('list-music', 'sm')}${t('القوائم', 'Playlists')} <span class="hint ltr">${S.lists.length}</span></a>
    </div>
    ${S.songs.length ? `<div class="toolbar">${searchBox('musicQ', S.musicQ, t('ابحث في الأغاني...', 'Search songs...'))}
      <button class="chip-btn" data-act="musicSort" aria-label="${t('الترتيب', 'Sort')}">${ic('arrow-up-down', 'xs')}${S.musicSort === 'name' ? t('الاسم', 'Name') : t('الأحدث', 'Newest')}</button></div>
    <div class="mt">${seg('musicTab', [['songs', t('الأغاني', 'Songs'), 'music'], ['albums', t('الألبومات', 'Albums'), 'disc-3'], ['artists', t('الفنانين', 'Artists'), 'user']], S.musicTab, t('العرض', 'View'))}</div>` : ''}
    <div class="mt">${body}</div>`;
}

function group(kind, name) {
  const list = listFor(`${kind}:${name}`), ctx = `${kind}:${name}`;
  return `${head(esc(name), { back: '#/music' })}
    <div class="group-head">${cover(list.find(coverUrl) || list[0] || {}, 'lg')}<div><h2>${esc(name)}</h2><p class="muted small">${kind === 'album' ? t('ألبوم', 'Album') : t('فنان', 'Artist')} · ${plural(list.length, 'أغنية', 'song')}</p></div></div>
    ${list.length ? `<div class="row-2" style="margin-bottom:16px"><button class="btn primary" data-act="playAll" data-ctx="${esc(ctx)}">${ic('play', 'sm fill')}${t('تشغيل الكل', 'Play all')}</button><button class="btn" data-act="shuffleAll" data-ctx="${esc(ctx)}">${ic('shuffle', 'sm')}${t('عشوائي', 'Shuffle')}</button></div>
    <div class="rows">${list.map((s) => songRow(s, ctx)).join('')}</div>` : empty('music', t('ما في أغاني', 'No songs'))}`;
}

function favorites() {
  const list = listFor('fav');
  return `${head(`${t('المفضلة', 'Favorites')}`, { back: '#/music' })}
    ${list.length ? `<div class="row-2" style="margin-bottom:16px"><button class="btn primary" data-act="playAll" data-ctx="fav">${ic('play', 'sm fill')}${t('تشغيل الكل', 'Play all')}</button><button class="btn" data-act="shuffleAll" data-ctx="fav">${ic('shuffle', 'sm')}${t('تشغيل عشوائي', 'Shuffle all')}</button></div>
      <div class="rows">${list.map((s) => songRow(s, 'fav')).join('')}</div>`
      : empty('heart', t('ما في أغاني مفضلة', 'No favorites yet'), t('اضغط على القلب جنب أي أغنية لتنضاف هون.', 'Tap the heart next to any song to add it here.'), `<a class="btn" href="#/music">${ic('music', 'sm')}${t('روح لأغانيي', 'Go to my music')}</a>`)}`;
}

function playlists() {
  const create = `<button class="btn primary block" data-act="newList">${ic('plus', 'sm')}${t('إنشاء قائمة تشغيل', 'New playlist')}</button>`;
  return `${head(t('قوائم التشغيل', 'Playlists'), { back: '#/music' })}${create}
    <div class="mt">${S.lists.length ? `<div class="rows">${S.lists.map((l) => {
      const first = l.songIds.map(song).find(Boolean);
      const n = l.songIds.filter(song).length;
      return `<div class="row"><a class="row-hit" href="#/playlists/${l.id}">${first ? cover(first) : `<span class="cover">${ic('list-music')}</span>`}<span class="main"><span class="title">${esc(l.name)}</span><span class="sub">${plural(n, 'أغنية', 'song')}</span></span></a>
        <button class="iconbtn" data-act="listMenu" data-id="${l.id}" aria-label="${t('خيارات', 'Options')}">${ic('ellipsis-vertical')}</button></div>`;
    }).join('')}</div>` : empty('list-music', t('ما في قوائم تشغيل', 'No playlists yet'), t('اعمل قائمة وضيف لها أغاني من مكتبتك.', 'Create one and add songs from your library.'))}</div>`;
}

function playlist(id) {
  const l = S.lists.find((x) => x.id === +id);
  if (!l) return head(t('قائمة التشغيل', 'Playlist'), { back: '#/playlists' }) + empty('list-music', t('هالقائمة مش موجودة', 'Playlist not found'));
  const ctx = `pl:${l.id}`, list = listFor(ctx);
  const reorder = (k) => `<span class="reorder"><button class="iconbtn" data-act="move" data-id="${l.id}" data-k="${k}" data-d="-1" ${k ? '' : 'disabled'} aria-label="${t('لفوق', 'Move up')}">${ic('arrow-up', 'xs')}</button><button class="iconbtn" data-act="move" data-id="${l.id}" data-k="${k}" data-d="1" ${k < list.length - 1 ? '' : 'disabled'} aria-label="${t('لتحت', 'Move down')}">${ic('arrow-down', 'xs')}</button></span>`;
  return `${head(esc(l.name), { back: '#/playlists', actions: `<button class="iconbtn" data-act="listMenu" data-id="${l.id}" aria-label="${t('خيارات', 'Options')}">${ic('ellipsis-vertical')}</button>` })}
    <div class="group-head">${list[0] ? cover(list.find(coverUrl) || list[0], 'lg') : `<span class="cover lg">${ic('list-music')}</span>`}<div><h2>${esc(l.name)}</h2><p class="muted small">${plural(list.length, 'أغنية', 'song')}</p></div></div>
    <div class="stack" style="margin-bottom:16px">
      ${list.length ? `<div class="row-2"><button class="btn primary" data-act="playAll" data-ctx="${ctx}">${ic('play', 'sm fill')}${t('تشغيل', 'Play')}</button><button class="btn" data-act="shuffleAll" data-ctx="${ctx}">${ic('shuffle', 'sm')}${t('عشوائي', 'Shuffle')}</button></div>` : ''}
      <button class="btn block" data-act="addSongs" data-id="${l.id}">${ic('list-plus', 'sm')}${t('إضافة أغاني', 'Add songs')}</button>
    </div>
    ${list.length ? `<div class="rows">${list.map((s, k) => songRow(s, ctx, reorder(k))).join('')}</div>` : empty('music', t('القائمة فاضية', 'This playlist is empty'), t('اضغط "إضافة أغاني" لتختار من مكتبتك.', 'Tap "Add songs" to pick from your library.'))}`;
}

function settings() {
  const theme = localStorage.theme || 'system';
  const songsSize = S.songs.reduce((n, s) => n + (s.blob?.size || 0), 0);
  later(async () => {
    const el = $('stUsage');
    if (!el) return;
    const e = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    el.textContent = e ? `${fmtSize(e.usage || 0)} / ${fmtSize(e.quota || 0)}` : t('غير معروف', 'Unknown');
    const p = $('stPersist');
    if (p) p.textContent = persisted ? t('محمي من المسح التلقائي', 'Protected from automatic clean-up') : t('المتصفح ممكن يمسح الملفات إذا قلّت المساحة. أضف التطبيق للشاشة الرئيسية لحمايتها.', 'The browser may clear files when space runs low. Add the app to your home screen to protect them.');
  });
  return `${head(t('الإعدادات', 'Settings'))}
    <div class="section-title" style="margin-top:4px">${t('المظهر', 'Appearance')}</div>
    ${seg('theme', [['system', t('النظام', 'System'), 'monitor'], ['light', t('فاتح', 'Light'), 'sun'], ['dark', t('داكن', 'Dark'), 'moon']], theme, t('المظهر', 'Appearance'))}
    <div class="section-title">${t('اللغة', 'Language')}</div>
    ${seg('uiLang', [['ar', 'العربية', 'languages'], ['en', 'English', 'globe']], lang(), t('اللغة', 'Language'))}
    <div class="section-title">${t('التخزين', 'Storage')}</div>
    <div class="card settings-group">
      <div class="setting">${ic('music')}<span class="main"><span class="title">${t('الأغاني', 'Songs')}</span><span class="sub">${plural(S.songs.length, 'أغنية', 'song')} · <span class="ltr">${fmtSize(songsSize)}</span></span></span></div>
      <div class="setting">${ic('hard-drive')}<span class="main"><span class="title">${t('المستخدم على الجهاز', 'Used on this device')}</span><span id="stUsage" class="sub ltr" style="text-align:start">…</span></span></div>
      <div class="setting">${ic('shield')}<span class="main"><span id="stPersist" class="sub" style="white-space:normal">…</span></span></div>
      <div class="setting"><button class="btn danger block sm" data-act="clearSongs" ${S.songs.length ? '' : 'disabled'}>${ic('trash-2', 'sm')}${t('حذف كل الأغاني', 'Delete all songs')}</button></div>
    </div>
    <div class="section-title">${t('الخصوصية', 'Privacy')}</div>
    <div class="card settings-group"><div class="prose">
      <p>${t('أغانيك ونصوصك بتنحفظ على هالجهاز بس، وما بتنرفع على أي سيرفر.', 'Your songs and transcripts are stored only on this device and are never uploaded to a server.')}</p>
      <p>${t('لما تحوّل صوت لنص، الصوت بينبعت لخدمة Groq للتحويل، والتطبيق ما بيحتفظ فيه.', 'When you transcribe, the audio is sent to Groq for transcription; the app does not keep it.')}</p>
    </div>
    <div class="setting"><button class="btn danger block sm" data-act="clearHist" ${S.hist.length ? '' : 'disabled'}>${ic('trash-2', 'sm')}${t('مسح سجل التحويلات', 'Clear transcript history')}</button></div></div>
    <div class="section-title">${t('حول التطبيق', 'About')}</div>
    <div class="card settings-group">
      <div class="setting">${ic('info')}<span class="main"><span class="title">VoiceMix</span><span class="sub">${t('الإصدار', 'Version')} <span class="ltr">${VERSION}</span></span></span></div>
      <div class="setting">${ic('download')}<span class="main"><span class="title">${t('ثبّته على الآيفون', 'Install on iPhone')}</span><span class="sub" style="white-space:normal">${t('من سفاري: زر المشاركة ← إضافة إلى الشاشة الرئيسية. بعدها بيفتح بدون إنترنت.', 'In Safari: Share → Add to Home Screen. It then opens offline.')}</span></span></div>
    </div>`;
}

/* ---------- router ---------- */
const routes = [
  [/^$/, home], [/^transcribe$/, transcribe], [/^record$/, record],
  [/^history$/, history], [/^history\/(\d+)$/, historyItem],
  [/^music$/, music], [/^music\/(album|artist)\/(.+)$/, group],
  [/^favorites$/, favorites], [/^playlists$/, playlists], [/^playlists\/(\d+)$/, playlist],
  [/^settings$/, settings],
];
const tabOf = { '': '', transcribe: 'transcribe', record: 'transcribe', history: 'history', music: 'music', favorites: 'music', playlists: 'music', settings: 'settings' };
let lastPath = null, afterQueue = [];
const later = (fn) => afterQueue.push(fn);

function render() {
  const path = location.hash.replace(/^#\/?/, '');
  let html;
  for (const [re, view] of routes) {
    const m = path.match(re);
    if (m) { html = view(...m.slice(1).map(decodeURIComponent)); break; }
  }
  html ??= home();
  // keep focus and caret in the search box / editor across re-renders
  const a = document.activeElement, id = a?.id, sel = [a?.selectionStart, a?.selectionEnd];
  $('view').innerHTML = html;
  if (id && $(id) && $(id) !== a && $('view').contains($(id))) { $(id).focus(); try { $(id).setSelectionRange(...sel); } catch {} }
  if (path !== lastPath) {
    scrollTo(0, 0);
    lastPath = path;
    // slide in from the side the finger came from (or a soft fade for taps)
    const v = $('view');
    v.classList.remove('enter', 'enter-l', 'enter-r');
    void v.offsetWidth;
    v.classList.add(swipeDir === 'right' ? 'enter-r' : swipeDir === 'left' ? 'enter-l' : 'enter');
    swipeDir = null;
  }
  renderNav(tabOf[path.split('/')[0]] ?? '');
  document.body.classList.toggle('selecting', !!SEL.kind);
  renderSelBar();
  renderMini();
  renderPlayer();
  const q = afterQueue; afterQueue = [];
  q.forEach((f) => f());
}

function renderNav(active) {
  const tabs = [['', 'house', t('الرئيسية', 'Home')], ['transcribe', 'audio-lines', t('التحويل', 'Transcribe')], ['music', 'music', t('أغانيي', 'Music')], ['history', 'history', t('السجل', 'History')], ['settings', 'settings', t('الإعدادات', 'Settings')]];
  $('tabbar').innerHTML = `<div class="inner">${tabs.map(([k, icon, label]) => `<a href="#/${k}" ${k === active ? 'aria-current="page"' : ''}>${ic(icon, 'sm')}<span>${label}</span></a>`).join('')}</div>`;
}

function renderSelBar() {
  const el = $('selbar');
  el.hidden = !SEL.kind;
  if (!SEL.kind) return;
  const n = SEL.ids.size, songs = SEL.kind === 'song', off = n ? '' : 'disabled';
  el.innerHTML = `<button class="iconbtn" data-act="selCancel" aria-label="${t('إلغاء التحديد', 'Cancel selection')}">${ic('x')}</button>
    <span class="main"><span class="title">${t(`${n} محدد`, `${n} selected`)}</span></span>
    <button class="btn sm" data-act="selAll">${t('الكل', 'All')}</button>
    ${songs ? `<button class="iconbtn" data-act="selFav" ${off} aria-label="${t('المفضلة', 'Favorite')}">${ic('heart')}</button>
      <button class="iconbtn" data-act="selAdd" ${off} aria-label="${t('أضف لقائمة تشغيل', 'Add to playlist')}">${ic('list-plus')}</button>` : ''}
    <button class="iconbtn danger" data-act="selDelete" ${off} aria-label="${t('حذف', 'Delete')}">${ic('trash-2')}</button>`;
}

/* ---------- players ---------- */
function renderMini() {
  const s = P.current(), m = $('mini');
  document.body.classList.toggle('has-mini', !!s);
  m.hidden = !s;
  if (!s) return;
  const paused = P.audio.paused;
  m.innerHTML = `<div class="mini-bar"><i id="miniProg"></i></div>
    <button class="row-hit" data-act="openPlayer" aria-label="${t('افتح المشغل', 'Open player')}">${cover(s, 'sm')}<span class="main"><span class="title">${esc(s.name)}</span><span class="sub">${esc(s.artist || t('أغنية محلية', 'Local song'))}</span></span></button>
    <button class="iconbtn fav ${s.fav ? 'on' : ''}" data-act="fav" data-id="${s.id}" aria-pressed="${!!s.fav}" aria-label="${t('المفضلة', 'Favorite')}">${ic('heart', s.fav ? 'fill sm' : 'sm')}</button>
    <span class="ltr" style="display:flex">
      <button class="iconbtn" data-act="toggle" aria-label="${paused ? t('تشغيل', 'Play') : t('إيقاف مؤقت', 'Pause')}">${ic(paused ? 'play' : 'pause', 'fill')}</button>
      <button class="iconbtn" data-act="next" aria-label="${t('التالية', 'Next')}">${ic('skip-forward', 'fill sm')}</button></span>`;
  tick();
}

function renderPlayer() {
  const el = $('player');
  if (!el.classList.contains('open')) return;
  const s = P.current();
  if (!s) return closePlayer();
  const st = P.state, paused = P.audio.paused;
  const sleep = st.sleepEnd ? t('بعد هالأغنية', 'After this song') : st.sleepAt ? t(`${Math.ceil((st.sleepAt - Date.now()) / 60000)} دقيقة`, `${Math.ceil((st.sleepAt - Date.now()) / 60000)} min`) : t('مؤقت النوم', 'Sleep timer');
  const repeatLabel = { off: t('التكرار متوقف', 'Repeat off'), all: t('تكرار الكل', 'Repeat all'), one: t('تكرار الأغنية', 'Repeat one') }[st.repeat];
  el.innerHTML = `<div class="player-inner">
    <header class="topbar"><button class="iconbtn" data-act="closePlayer" aria-label="${t('إغلاق المشغل', 'Close player')}">${ic('chevron-down')}</button>
      <span class="eyebrow">${t('يعمل الآن', 'Now playing')}</span>
      <button class="iconbtn" data-act="songMenu" data-id="${s.id}" data-ctx="player" aria-label="${t('خيارات', 'Options')}">${ic('ellipsis-vertical')}</button></header>
    <div class="art">${cover(s, 'xl')}</div>
    <div class="np"><div class="main"><h2 class="truncate">${esc(s.name)}</h2><p class="sub">${esc([s.artist, s.album].filter(Boolean).join(' · ') || t('أغنية محلية', 'Local song'))}</p></div>
      <button class="iconbtn fav ${s.fav ? 'on' : ''}" data-act="fav" data-id="${s.id}" aria-pressed="${!!s.fav}" aria-label="${t('المفضلة', 'Favorite')}">${ic('heart', s.fav ? 'fill' : '')}</button></div>
    <div class="ltr"><input id="seek" class="range" type="range" min="0" max="1" step="0.1" value="0" data-input="seek" data-change="seekEnd" aria-label="${t('موضع التشغيل', 'Position')}">
      <div class="times"><span id="tCur">0:00</span><span id="tDur">${fmtTime(s.duration)}</span></div></div>
    <div class="controls ltr">
      <button class="iconbtn ${st.shuffle ? 'on' : ''}" data-act="shuffle" aria-pressed="${st.shuffle}" aria-label="${t('تشغيل عشوائي', 'Shuffle')}">${ic('shuffle')}</button>
      <button class="iconbtn" data-act="prev" aria-label="${t('السابقة', 'Previous')}">${ic('skip-back', 'fill lg')}</button>
      <button class="play" data-act="toggle" aria-label="${paused ? t('تشغيل', 'Play') : t('إيقاف مؤقت', 'Pause')}">${ic(paused ? 'play' : 'pause', 'fill')}</button>
      <button class="iconbtn" data-act="next" aria-label="${t('التالية', 'Next')}">${ic('skip-forward', 'fill lg')}</button>
      <button class="iconbtn ${st.repeat !== 'off' ? 'on' : ''}" data-act="repeat" aria-label="${repeatLabel}" title="${repeatLabel}">${ic(st.repeat === 'one' ? 'repeat-1' : 'repeat')}</button>
    </div>
    ${P.volumeWorks ? `<div class="vol ltr">${ic('volume-2', 'sm')}<input id="vol" class="range" type="range" min="0" max="1" step="0.01" value="${P.audio.volume}" style="--p:${P.audio.volume * 100}%" data-input="vol" aria-label="${t('الصوت', 'Volume')}"></div>` : ''}
    <div class="extras">
      <button class="extra ${st.rate !== 1 ? 'on' : ''}" data-act="speed"><span class="pill ltr">${st.rate}x</span>${t('سرعة التشغيل', 'Speed')}</button>
      <button class="extra ${st.sleepAt || st.sleepEnd ? 'on' : ''}" data-act="sleep">${ic('timer')}${sleep}</button>
      <button class="extra" data-act="queue">${ic('list-music')}${t('قائمة الانتظار', 'Queue')}</button>
    </div></div>`;
  tick();
}

let seeking = false;
function tick() {
  const a = P.audio, d = a.duration || P.current()?.duration || 0, pct = d ? (a.currentTime / d) * 100 : 0;
  const mp = $('miniProg');
  if (mp) mp.style.width = pct + '%';
  const seek = $('seek');
  if (seek && !seeking) { seek.max = d || 1; seek.value = a.currentTime; seek.style.setProperty('--p', pct + '%'); $('tCur').textContent = fmtTime(a.currentTime); }
  if ($('tDur')) $('tDur').textContent = fmtTime(d);
}
P.audio.addEventListener('timeupdate', tick);
P.audio.addEventListener('loadedmetadata', () => {
  tick();
  const s = P.current();
  if (s && !s.duration && isFinite(P.audio.duration)) { s.duration = P.audio.duration; db.put('songs', s); } // songs added before durations were stored
});
P.subscribe(() => { render(); if ($('dlg').dataset.kind === 'queue') showQueue(); });

function openPlayer() {
  $('player').classList.add('open');
  $('player').setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  renderPlayer();
}
function closePlayer() {
  $('player').classList.remove('open');
  $('player').setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

/* ---------- dialogs ---------- */
const dlg = $('dlg');
function openDialog(html, cls = '', kind = '') {
  if (dlg.open) dlg.close('');
  return new Promise((ok) => {
    dlg.className = cls;
    dlg.dataset.kind = kind;
    dlg.innerHTML = html;
    dlg.returnValue = '';
    dlg.onclose = () => { dlg.dataset.kind = ''; ok(dlg.returnValue); };
    dlg.showModal();
    // menus open with nothing highlighted (showModal focuses the first button); fields with autofocus keep it
    if (!dlg.querySelector('[autofocus]')) dlg.focus();
  });
}
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(''); }); // tap outside closes

async function ask({ title, text = '', value = null, ok = t('تم', 'OK'), danger = false }) {
  const r = await openDialog(`<form method="dialog" class="dlg-body"><h2>${esc(title)}</h2>
    ${text ? `<p class="muted small">${esc(text)}</p>` : ''}
    ${value !== null ? `<input class="input" name="v" value="${esc(value)}" required autofocus dir="auto" maxlength="120">` : ''}
    <div class="dlg-actions"><button class="btn ${danger ? 'danger-solid' : 'primary'}" value="ok">${esc(ok)}</button><button type="button" class="btn" data-act="dlgCancel">${t('إلغاء', 'Cancel')}</button></div></form>`);
  if (r !== 'ok') return null;
  return value !== null ? dlg.querySelector('[name=v]').value.trim() || null : true;
}

async function menu(title, items) {
  items = items.filter(Boolean);
  const r = await openDialog(`<form method="dialog" class="dlg-body"><h2>${esc(title)}</h2><div class="menu-list">
    ${items.map((it, k) => `<button class="menu-item ${it.danger ? 'danger' : ''} ${it.current ? 'current' : ''}" value="${k}">${ic(it.icon)}<span class="truncate">${esc(it.label)}</span></button>`).join('')}</div>
    <button type="button" class="btn block" data-act="dlgCancel">${t('إلغاء', 'Cancel')}</button></form>`, 'menu');
  if (r !== '') await items[+r]?.run();
}

function showQueue() {
  const { queue, index } = P.getQueue();
  const html = `<div class="dlg-body"><h2>${t('قائمة الانتظار', 'Queue')} <span class="muted small ltr">(${queue.length})</span></h2><div class="menu-list">
    ${queue.map((s, k) => `<div class="row ${k === index ? 'playing' : ''}" style="padding:4px 6px"><button class="row-hit" data-act="qJump" data-k="${k}">${cover(s, 'sm')}<span class="main"><span class="title">${esc(s.name)}</span><span class="sub">${esc(s.artist || '')}</span></span></button>
      <button class="iconbtn" data-act="qRemove" data-k="${k}" aria-label="${t('شيل من الانتظار', 'Remove from queue')}">${ic('x', 'sm')}</button></div>`).join('')}</div>
    <button type="button" class="btn block" data-act="dlgCancel">${t('إغلاق', 'Close')}</button></div>`;
  if (dlg.open && dlg.dataset.kind === 'queue') dlg.innerHTML = html;
  else openDialog(html, 'menu', 'queue');
}

async function pickSongs(title, songs) {
  const r = await openDialog(`<form method="dialog" class="dlg-body"><h2>${esc(title)}</h2><div class="picklist">
    ${songs.map((s) => `<label class="pick">${cover(s, 'sm')}<span class="main"><span class="title">${esc(s.name)}</span><span class="sub">${esc(s.artist || '')}</span></span><input type="checkbox" name="s" value="${s.id}"></label>`).join('')}</div>
    <div class="dlg-actions"><button class="btn primary" value="ok">${t('إضافة', 'Add')}</button><button type="button" class="btn" data-act="dlgCancel">${t('إلغاء', 'Cancel')}</button></div></form>`);
  return r === 'ok' ? [...dlg.querySelectorAll('[name=s]:checked')].map((x) => +x.value) : null;
}

let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

/* ---------- transcription (Groq through /api/transcribe) ---------- */
// GitHub Pages only serves files and answers POST with 405, so that copy uses the Vercel server
const API = (location.hostname.endsWith('.github.io') ? 'https://transparevoice.vercel.app' : '') + '/api/transcribe';
function loadFiles(files) {
  if (TX.state === 'working') return toast(t('في تحويل شغّال، استنى يخلص أو ألغيه.', 'A transcription is running. Wait or cancel it.'));
  Object.assign(TX, { files, state: 'ready', stage: '', parts: [], text: '', error: '', entryId: null });
  if (location.hash !== '#/transcribe') location.hash = '#/transcribe';
  else render();
}

async function startTx() {
  if (!TX.files.length || TX.state === 'working') return;
  if (!navigator.onLine) { Object.assign(TX, { state: 'error', error: t('ما في إنترنت. التحويل بيحتاج اتصال.', 'No internet. Transcription needs a connection.') }); return render(); }
  Object.assign(TX, { state: 'working', error: '', ctl: new AbortController(), t0: performance.now() });
  const signal = TX.ctl.signal;
  try {
    if (!TX.parts.length) {
      TX.stage = 'decode'; render();
      const parts = [];
      // A 16kHz AudioContext resamples to what Whisper expects and pulls the audio track out of videos
      const ctx = new AudioContext({ sampleRate: 16000 });
      try {
        for (const file of TX.files) {
          try {
            const audio = (await ctx.decodeAudioData(await file.arrayBuffer())).getChannelData(0);
            // 10-minute chunks (~2.4MB MP3 each, under Groq's 25MB limit), all sent in parallel
            for (const c of splitAudio(audio, 16000, 600)) parts.push({ file, sec: c.length / 16000, mp3: encodeMp3(c), text: null, state: 'wait' });
          } catch {
            // one bad file shouldn't throw away the others' text
            parts.push({ file, sec: 0, bad: true, text: t('(ما قدرت أقرأ هالملف)', "(couldn't read this file)"), state: 'done' });
          }
          if (signal.aborted) throw new DOMException('', 'AbortError');
        }
      } finally { ctx.close(); }
      if (parts.every((p) => p.bad)) throw new Error(t('ما قدرت أقرأ الملف. جرّب ملف صوت أو فيديو تاني.', "Couldn't read the file. Try another audio or video file."));
      TX.parts = parts;
    }
    TX.stage = 'send'; render();
    const results = await Promise.allSettled(TX.parts.map(async (p) => {
      if (p.text !== null) return; // done in an earlier attempt: retry only sends the failed parts
      p.state = 'work';
      try {
        const fd = new FormData();
        fd.append('file', p.mp3, 'audio.mp3');
        fd.append('model', 'whisper-large-v3-turbo');
        if (TX.lang) fd.append('language', TX.lang);
        const r = await fetch(API, { method: 'POST', body: fd, signal });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error?.message || 'HTTP ' + r.status);
        p.text = (j.text || '').trim();
        p.state = 'done';
      } catch (e) {
        p.state = signal.aborted ? 'wait' : 'fail';
        throw e;
      } finally { if (TX.state === 'working') render(); }
    }));
    if (signal.aborted) throw new DOMException('', 'AbortError');
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) {
      const n = TX.parts.filter((p) => p.state === 'fail').length;
      throw new Error((navigator.onLine ? '' : t('انقطع الإنترنت. ', 'The connection dropped. ')) + (TX.parts.length > 1 ? t(`فشل ${n} من ${TX.parts.length} أجزاء. `, `${n} of ${TX.parts.length} parts failed. `) : '') + failed.reason.message);
    }
    const texts = TX.files.map((f) => TX.parts.filter((p) => p.file === f).map((p) => p.text).filter(Boolean).join(' '));
    // several files come out numbered in one text, like the Android app
    TX.text = texts.length === 1 ? texts[0] : texts.map((x, i) => `${t('الفويس', 'Voice')} ${i + 1}\n${x || t('(ما في كلام)', '(no speech)')}`).join('\n\n');
    TX.took = (performance.now() - TX.t0) / 1000;
    TX.state = 'done';
    const entry = { id: Date.now(), name: txName(), text: TX.text, at: new Date().toISOString(), lang: TX.lang, duration: Math.round(partsDuration()) };
    S.hist.unshift(entry);
    TX.entryId = entry.id;
    if (!setHistory(S.hist)) toast(t('ما قدرت أحفظ بالسجل: المساحة ممتلئة', "Couldn't save to history: storage is full"));
  } catch (e) {
    if (e.name === 'AbortError') { TX.state = 'ready'; toast(t('انلغى التحويل', 'Transcription cancelled')); }
    else Object.assign(TX, { state: 'error', error: e.message }); // the files and finished parts stay, so "try again" continues
  }
  render();
}

function textOf(src) {
  if (src === 'tx') return { text: TX.text, name: txName() };
  const h = S.hist.find((x) => x.id === +src.slice(2));
  return { text: h?.text ?? '', name: h?.name ?? 'transcript' };
}
function saveHistText(id, text) {
  const h = S.hist.find((x) => x.id === id);
  if (!h || h.text === text) return;
  h.text = text;
  if (!setHistory(S.hist)) toast(t('ما قدرت أحفظ التعديل', "Couldn't save the edit"));
}

/* ---------- recording ---------- */
const recElapsed = () => REC.ms + (REC.state === 'recording' ? Date.now() - REC.since : 0);
async function recStart() {
  if (TX.state === 'working') return toast(t('في تحويل شغّال، استنى يخلص.', 'A transcription is running, please wait.'));
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const rec = new MediaRecorder(stream), parts = [];
    const ctx = new AudioContext(), an = ctx.createAnalyser();
    an.fftSize = 256;
    ctx.createMediaStreamSource(stream).connect(an);
    Object.assign(REC, { state: 'recording', stream, rec, ctx, an, ms: 0, since: Date.now(), discard: false });
    rec.ondataavailable = (e) => parts.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((tr) => tr.stop());
      ctx.close();
      clearInterval(REC.timer);
      const discard = REC.discard;
      Object.assign(REC, { state: 'idle', ms: 0 });
      if (discard) return render();
      loadFiles([new File(parts, t('تسجيل صوتي', 'Voice recording'), { type: rec.mimeType })]);
      startTx();
    };
    rec.start();
    REC.timer = setInterval(() => { const el = $('recTime'); if (el) el.textContent = fmtTime(recElapsed() / 1000); }, 250);
    render();
    requestAnimationFrame(drawWave);
  } catch (e) {
    toast(t('ما قدرت أوصل للميكروفون: ', 'Microphone unavailable: ') + e.message);
  }
}
function drawWave() {
  if (REC.state === 'idle') return;
  requestAnimationFrame(drawWave);
  const c = $('wave');
  if (!c) return;
  const dpr = devicePixelRatio || 1, w = c.clientWidth * dpr, h = c.clientHeight * dpr;
  if (c.width !== w) { c.width = w; c.height = h; }
  const g = c.getContext('2d'), data = new Uint8Array(REC.an.frequencyBinCount);
  REC.an.getByteFrequencyData(data);
  g.clearRect(0, 0, w, h);
  const css = getComputedStyle(document.documentElement);
  const grad = g.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#7C3AED'); grad.addColorStop(1, '#C026D3');
  g.fillStyle = REC.state === 'paused' ? css.getPropertyValue('--border') : grad;
  const bars = 40, bw = w / bars;
  for (let k = 0; k < bars; k++) {
    // mirror around the middle so the wave looks centered
    const v = REC.state === 'paused' ? 0.04 : data[Math.floor((Math.abs(k - bars / 2) / (bars / 2)) * 40)] / 255;
    const bh = Math.max(4 * dpr, v * h * 0.95);
    g.beginPath();
    g.roundRect?.(k * bw + bw * 0.25, (h - bh) / 2, bw * 0.5, bh, bw * 0.25) ?? g.rect(k * bw + bw * 0.25, (h - bh) / 2, bw * 0.5, bh);
    g.fill();
  }
}

/* ---------- songs ---------- */
// null = this device can't play it; 0 = playable but length unknown yet
const probeDuration = (blob) => new Promise((ok) => {
  const a = new Audio(), u = URL.createObjectURL(blob);
  const done = (d) => { URL.revokeObjectURL(u); ok(d === null ? null : isFinite(d) ? d : 0); };
  a.preload = 'metadata';
  a.onloadedmetadata = () => done(a.duration);
  a.onerror = () => done(null);
  setTimeout(() => done(0), 6000);
  a.src = u;
});

// iPhone often gives no type for files from downloader apps; without the right type Safari won't play them
const typeByExt = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', amr: 'audio/amr', caf: 'audio/x-caf', aiff: 'audio/aiff', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp' };

async function addSongs(files) {
  let added = 0;
  for (const [k, f] of files.entries()) {
    toast(t(`عم يضيف ${k + 1} من ${files.length}...`, `Adding ${k + 1} of ${files.length}...`));
    try {
      const buf = await f.arrayBuffer();
      let tag = {};
      try { tag = readId3(buf); } catch {} // a broken tag shouldn't stop the song being added
      // copied into a plain Blob: older iOS Safari fails to store File objects in IndexedDB
      const blob = new Blob([buf], { type: f.type || typeByExt[f.name.split('.').pop().toLowerCase()] || 'audio/mpeg' });
      // the pickers accept any file (iPhone greys out audio types it doesn't label as audio), so check it really plays
      const duration = await probeDuration(blob);
      if (duration === null) throw new Error(t('هالملف مش صوت أو فيديو بيشتغل على هالجهاز', 'not an audio or video file this device can play'));
      const s = { name: tag.title || f.name.replace(/\.[^.]+$/, ''), artist: tag.artist || '', album: tag.album || '', cover: tag.cover || null, blob, fav: false, addedAt: Date.now(), duration };
      s.id = await db.put('songs', s);
      S.songs.push(s);
      added++;
    } catch (e) {
      toast(t(`ما قدرت أضيف ${f.name}: `, `Couldn't add ${f.name}: `) + e.message);
    }
  }
  if (added) toast(t(`انضاف ${plural(added, 'أغنية', 'song')}`, `Added ${plural(added, 'أغنية', 'song')}`));
  render();
}

// one song (from its menu) or many (from long-press selection); true when done
async function removeSongs(list) {
  const title = list.length === 1 ? t(`حذف "${list[0].name}"؟`, `Delete "${list[0].name}"?`) : t(`حذف ${list.length} أغاني؟`, `Delete ${list.length} songs?`);
  if (!(await ask({ title, text: t('رح تنحذف من مكتبتك ومن كل القوائم.', 'They will be removed from your library and all playlists.'), ok: t('حذف', 'Delete'), danger: true }))) return false;
  const gone = new Set(list.map((s) => s.id));
  for (const id of gone) { await db.del('songs', id); dropCover(id); P.forget(id); }
  S.songs = S.songs.filter((x) => !gone.has(x.id));
  for (const l of S.lists) if (l.songIds.some((id) => gone.has(id))) { l.songIds = l.songIds.filter((id) => !gone.has(id)); await db.put('lists', l); }
  toast(list.length === 1 ? t('انحذفت الأغنية', 'Song deleted') : t(`انحذف ${list.length} أغاني`, `${list.length} songs deleted`));
  render();
  return true;
}

async function addToList(list) {
  let done = false;
  const put = async (l) => {
    const fresh = list.filter((s) => !l.songIds.includes(s.id));
    if (!fresh.length) return toast(t('موجودة أصلاً بهالقائمة', 'Already in this playlist'));
    l.songIds.push(...fresh.map((s) => s.id));
    await db.put('lists', l);
    toast(t(`انضاف ${plural(fresh.length, 'أغنية', 'song')} لـ ${l.name}`, `Added ${plural(fresh.length, 'أغنية', 'song')} to ${l.name}`));
    done = true;
  };
  await menu(t('أضف لقائمة', 'Add to playlist'), [
    ...S.lists.map((l) => ({ icon: 'list-music', label: l.name, run: () => put(l) })),
    { icon: 'plus', label: t('قائمة جديدة...', 'New playlist...'), run: async () => { const l = await newList(); if (l) await put(l); } },
  ]);
  render();
  return done;
}

async function newList() {
  const name = await ask({ title: t('قائمة تشغيل جديدة', 'New playlist'), value: '', ok: t('إنشاء', 'Create') });
  if (!name) return null;
  const l = { name, songIds: [] };
  l.id = await db.put('lists', l);
  S.lists.push(l);
  toast(t('انعملت القائمة', 'Playlist created'));
  return l;
}

async function listMenu(l) {
  await menu(l.name, [
    { icon: 'play', label: t('تشغيل', 'Play'), run: () => P.playList(listFor(`pl:${l.id}`), 0, false) },
    { icon: 'pencil', label: t('تعديل الاسم', 'Rename'), run: async () => {
      const name = await ask({ title: t('اسم القائمة', 'Playlist name'), value: l.name, ok: t('حفظ', 'Save') });
      if (name) { l.name = name; await db.put('lists', l); render(); }
    } },
    { icon: 'trash-2', label: t('حذف القائمة', 'Delete playlist'), danger: true, run: async () => {
      if (!(await ask({ title: t(`حذف "${l.name}"؟`, `Delete "${l.name}"?`), text: t('الأغاني بتضل بمكتبتك.', 'The songs stay in your library.'), ok: t('حذف', 'Delete'), danger: true }))) return;
      await db.del('lists', l.id);
      S.lists = S.lists.filter((x) => x.id !== l.id);
      if (location.hash === `#/playlists/${l.id}`) location.hash = '#/playlists';
      else render();
    } },
  ]);
}

/* ---------- actions (event delegation: data-act on any button) ---------- */
const act = {
  dlgCancel: () => dlg.close(''),
  selCancel: () => { exitSel(); render(); },
  selAll: () => {
    const ids = [...document.querySelectorAll('#view [data-sel]')].map((r) => +r.dataset.id);
    SEL.ids = new Set(ids.every((id) => SEL.ids.has(id)) ? [] : ids); // second tap clears
    render();
  },
  selFav: async () => {
    const list = [...SEL.ids].map(song).filter(Boolean), on = !list.every((s) => s.fav);
    for (const s of list) { s.fav = on; await db.put('songs', s); }
    toast(on ? t('انضافوا للمفضلة', 'Added to favorites') : t('انشالوا من المفضلة', 'Removed from favorites'));
    exitSel(); render();
  },
  selAdd: async () => { if (await addToList([...SEL.ids].map(song).filter(Boolean))) { exitSel(); render(); } },
  selDelete: async () => {
    const ids = [...SEL.ids];
    if (SEL.kind === 'hist') {
      if (!(await ask({ title: t(`حذف ${ids.length} نصوص؟`, `Delete ${ids.length} transcripts?`), ok: t('حذف', 'Delete'), danger: true }))) return;
      S.hist = S.hist.filter((h) => !SEL.ids.has(h.id));
      setHistory(S.hist);
      toast(t('انحذفت النصوص', 'Transcripts deleted'));
      exitSel(); return render();
    }
    const list = ids.map(song).filter(Boolean);
    const removeFromLibrary = async () => { if (await removeSongs(list)) { exitSel(); render(); } };
    if (!SEL.ctx.startsWith('pl:')) return removeFromLibrary();
    // inside a playlist: ask whether to take them out of the playlist or delete them for good
    const l = S.lists.find((x) => x.id === +SEL.ctx.slice(3));
    await menu(plural(ids.length, 'أغنية', 'song'), [
      { icon: 'x', label: t('شيل من القائمة', 'Remove from playlist'), run: async () => {
        l.songIds = l.songIds.filter((id) => !SEL.ids.has(id));
        await db.put('lists', l);
        exitSel(); render();
      } },
      { icon: 'trash-2', label: t('حذف من المكتبة', 'Remove from library'), danger: true, run: removeFromLibrary },
    ]);
  },
  openPlayer, closePlayer,
  toggle: () => P.toggle(),
  next: () => P.next(),
  prev: () => P.prev(),
  shuffle: () => P.toggleShuffle(),
  repeat: () => P.cycleRepeat(),
  speed: () => { const r = [1, 1.25, 1.5, 2, 0.75]; P.setRate(r[(r.indexOf(P.state.rate) + 1) % r.length]); },
  sleep: () => menu(t('مؤقت النوم', 'Sleep timer'), [
    ...[15, 30, 60].map((m) => ({ icon: 'timer', label: t(`${m} دقيقة`, `${m} minutes`), run: () => { P.setSleep(m); toast(t(`رح يوقف بعد ${m} دقيقة`, `Stopping in ${m} minutes`)); } })),
    { icon: 'music', label: t('بعد هالأغنية', 'After this song'), run: () => P.setSleep('end') },
    (P.state.sleepAt || P.state.sleepEnd) && { icon: 'x', label: t('إيقاف المؤقت', 'Turn off'), run: () => P.setSleep(0) },
  ]),
  queue: showQueue,
  qJump: ({ k }) => P.jump(+k),
  qRemove: ({ k }) => P.removeAt(+k),
  resume: ({ id }) => { const all = listFor('recent'); P.playList(all, all.findIndex((s) => s.id === +id), false); },
  playIn: ({ ctx, id }) => { const l = listFor(ctx); P.playList(l, l.findIndex((s) => s.id === +id)); },
  playAll: ({ ctx }) => P.playList(listFor(ctx), 0, false),
  shuffleAll: ({ ctx }) => { const l = listFor(ctx); P.playList(l, (Math.random() * l.length) | 0, true); },
  fav: async ({ id }) => {
    const s = song(id);
    s.fav = !s.fav;
    await db.put('songs', s);
    render();
  },
  songMenu: ({ id, ctx }) => {
    const s = song(id), inList = ctx?.startsWith('pl:');
    return menu(s.name, [
      { icon: 'play', label: t('تشغيل', 'Play'), run: () => act.playIn({ ctx: ctx === 'player' ? 'recent' : ctx, id }) },
      { icon: 'list-plus', label: t('أضف لقائمة تشغيل', 'Add to playlist'), run: () => addToList([s]) },
      { icon: 'pencil', label: t('تعديل الاسم', 'Rename'), run: async () => {
        const name = await ask({ title: t('اسم الأغنية', 'Song name'), value: s.name, ok: t('حفظ', 'Save') });
        if (name) { s.name = name; await db.put('songs', s); render(); }
      } },
      inList && { icon: 'x', label: t('شيل من القائمة', 'Remove from playlist'), run: async () => {
        const l = S.lists.find((x) => x.id === +ctx.slice(3));
        l.songIds = l.songIds.filter((x) => x !== s.id);
        await db.put('lists', l);
        render();
      } },
      { icon: 'trash-2', label: t('حذف من المكتبة', 'Remove from library'), danger: true, run: () => removeSongs([s]) },
    ]);
  },
  newList: async () => { if (await newList()) render(); },
  listMenu: ({ id }) => listMenu(S.lists.find((l) => l.id === +id)),
  addSongs: async ({ id }) => {
    const l = S.lists.find((x) => x.id === +id);
    const avail = S.songs.filter((s) => !l.songIds.includes(s.id));
    if (!avail.length) return toast(S.songs.length ? t('كل أغانيك موجودة بهالقائمة', 'All your songs are already here') : t('ضيف أغاني لمكتبتك أول', 'Add songs to your library first'));
    const ids = await pickSongs(t(`أضف لـ ${l.name}`, `Add to ${l.name}`), avail);
    if (!ids?.length) return;
    l.songIds.push(...ids);
    await db.put('lists', l);
    toast(t(`انضاف ${plural(ids.length, 'أغنية', 'song')}`, `Added ${plural(ids.length, 'أغنية', 'song')}`));
    render();
  },
  move: async ({ id, k, d }) => {
    const l = S.lists.find((x) => x.id === +id);
    // songIds may hold ids of deleted songs: reorder the visible list, then write it back
    const ids = l.songIds.filter(song), a = +k, b = a + +d;
    if (b < 0 || b >= ids.length) return;
    [ids[a], ids[b]] = [ids[b], ids[a]];
    l.songIds = ids;
    await db.put('lists', l);
    render();
  },
  musicTab: ({ v }) => { S.musicTab = v; render(); },
  musicSort: () => { S.musicSort = S.musicSort === 'name' ? 'date' : 'name'; localStorage.musicSort = S.musicSort; render(); },
  histSort: ({ v }) => { S.histSort = v; render(); },
  histMenu: ({ id }) => {
    const h = S.hist.find((x) => x.id === +id);
    return menu(h.name || t('فويس', 'Voice note'), [
      { icon: 'file-text', label: t('فتح', 'Open'), run: () => { location.hash = `#/history/${h.id}`; } },
      { icon: 'copy', label: t('نسخ النص', 'Copy text'), run: () => act.copy({ src: `h:${h.id}` }) },
      { icon: 'share-2', label: t('مشاركة', 'Share'), run: () => act.share({ src: `h:${h.id}` }) },
      { icon: 'trash-2', label: t('حذف', 'Delete'), danger: true, run: () => act.histDelete({ id }) },
    ]);
  },
  histDelete: async ({ id }) => {
    if (!(await ask({ title: t('حذف هالنص؟', 'Delete this transcript?'), ok: t('حذف', 'Delete'), danger: true }))) return;
    S.hist = S.hist.filter((x) => x.id !== +id);
    setHistory(S.hist);
    toast(t('انحذف النص', 'Transcript deleted'));
    if (location.hash.startsWith('#/history/')) location.hash = '#/history';
    else render();
  },
  copy: async ({ src }) => {
    try { await navigator.clipboard.writeText(textOf(src).text); toast(t('تم النسخ', 'Copied')); }
    catch { toast(t('ما قدرت أنسخ', "Couldn't copy")); }
  },
  download: ({ src }) => {
    const { text, name } = textOf(src);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' })); // BOM so Arabic opens right in Notepad
    a.download = `${name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_') || 'transcript'}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  share: async ({ src }) => {
    const { text, name } = textOf(src);
    if (navigator.share) { try { await navigator.share({ title: name, text }); } catch {} } // cancelling the share sheet is not an error
    else act.copy({ src });
  },
  txLang: ({ v }) => { TX.lang = v; localStorage.txLang = v; render(); },
  txStart: startTx,
  txCancel: () => TX.ctl?.abort(),
  txRemove: ({ i }) => {
    const [f] = TX.files.splice(+i, 1);
    Object.assign(TX, { state: TX.files.length ? 'ready' : 'idle', parts: TX.parts.filter((p) => p.file !== f), error: '' });
    if (TX.parts.every((p) => p.bad)) TX.parts = [];
    render();
  },
  txNew: () => { Object.assign(TX, { files: [], state: 'idle', parts: [], text: '', error: '', entryId: null }); render(); },
  recStart,
  recPause: () => { REC.rec.pause(); REC.ms += Date.now() - REC.since; REC.state = 'paused'; render(); },
  recResume: () => { REC.rec.resume(); REC.since = Date.now(); REC.state = 'recording'; render(); },
  recStop: () => REC.rec.stop(),
  recCancel: async () => {
    if (!(await ask({ title: t('إلغاء التسجيل؟', 'Discard recording?'), text: t('التسجيل رح ينحذف.', 'The recording will be deleted.'), ok: t('إلغاء التسجيل', 'Discard'), danger: true }))) return;
    if (REC.state === 'idle') return;
    REC.discard = true;
    REC.rec.stop();
  },
  theme: ({ v }) => { localStorage.theme = v; applyTheme(); render(); },
  uiLang: ({ v }) => { localStorage.lang = v; applyLang(); render(); },
  clearHist: async () => {
    if (!(await ask({ title: t('مسح كل السجل؟', 'Clear all history?'), text: t('كل النصوص المحفوظة رح تنحذف من هالجهاز.', 'All saved transcripts will be deleted from this device.'), ok: t('مسح', 'Clear'), danger: true }))) return;
    S.hist = [];
    setHistory(S.hist);
    toast(t('انمسح السجل', 'History cleared'));
    render();
  },
  clearSongs: async () => {
    if (!(await ask({ title: t('حذف كل الأغاني؟', 'Delete all songs?'), text: t('كل الأغاني رح تنحذف من هالجهاز، والقوائم بتضل فاضية.', 'All songs will be deleted from this device; playlists stay, empty.'), ok: t('حذف الكل', 'Delete all'), danger: true }))) return;
    P.stop();
    await db.clear('songs');
    S.songs.forEach((s) => dropCover(s.id));
    S.songs = [];
    for (const l of S.lists) { l.songIds = []; await db.put('lists', l); }
    toast(t('انحذفت كل الأغاني', 'All songs deleted'));
    render();
  },
};

const inputs = {
  musicQ: (el) => { S.musicQ = el.value; render(); },
  histQ: (el) => { S.histQ = el.value; render(); },
  txText: (el) => { TX.text = el.value; },
  histText: () => {},
  seek: (el) => { seeking = true; $('tCur').textContent = fmtTime(el.value); el.style.setProperty('--p', (el.value / el.max) * 100 + '%'); },
  vol: (el) => { P.audio.volume = +el.value; el.style.setProperty('--p', el.value * 100 + '%'); },
};
const changes = {
  txSave: (el) => saveHistText(TX.entryId, el.value),
  histSave: (el) => saveHistText(+el.dataset.id, el.value),
  seekEnd: (el) => { P.audio.currentTime = +el.value; seeking = false; },
};

/* long press a song or transcript to select it; then taps add or remove more */
let pressTimer = 0, pressAt = null, swallowClick = false;
document.addEventListener('pointerdown', (e) => {
  swallowClick = false;
  const row = e.target.closest('#view [data-sel]');
  if (!row || e.button > 0 || e.target.closest('[data-act]:not(.row-hit), a:not(.row-hit)')) return;
  pressAt = [e.clientX, e.clientY];
  clearTimeout(pressTimer);
  pressTimer = setTimeout(() => {
    swallowClick = true; // the finger lifting would otherwise also "tap" the row
    if (SEL.kind !== row.dataset.sel) { exitSel(); SEL.kind = row.dataset.sel; SEL.ctx = row.dataset.ctx || ''; }
    SEL.ids.add(+row.dataset.id);
    navigator.vibrate?.(15);
    render();
  }, 450);
});
document.addEventListener('pointermove', (e) => { if (pressAt && Math.hypot(e.clientX - pressAt[0], e.clientY - pressAt[1]) > 10) clearTimeout(pressTimer); });
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { clearTimeout(pressTimer); pressAt = null; });
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-sel]')) e.preventDefault(); });

/* swipe sideways to move between the bottom tabs */
const TAB_ORDER = ['', 'transcribe', 'music', 'history', 'settings'];
let touchFrom = null;
document.addEventListener('touchstart', (e) => {
  const p = e.touches[0];
  const blocked = e.touches.length > 1 || SEL.kind || dlg.open || $('player').classList.contains('open')
    || p.clientX < 24 || p.clientX > innerWidth - 24 // screen edges belong to the system back gesture
    || e.target.closest('input, textarea, canvas, .tabbar, .mini, .selbar');
  touchFrom = blocked ? null : { x: p.clientX, y: p.clientY, at: Date.now() };
}, { passive: true });
document.addEventListener('touchend', (e) => {
  if (!touchFrom) return;
  const p = e.changedTouches[0], dx = p.clientX - touchFrom.x, dy = p.clientY - touchFrom.y, quick = Date.now() - touchFrom.at < 700;
  touchFrom = null;
  if (!quick || Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
  // the finger moving right opens the tab to the right of this one in the bar; in Arabic the bar runs right to left
  const cur = TAB_ORDER.indexOf(tabOf[location.hash.replace(/^#\/?/, '').split('/')[0]] ?? '');
  const next = TAB_ORDER[cur + ((dx > 0) === (document.documentElement.dir === 'rtl') ? -1 : 1)];
  if (next === undefined) return;
  swipeDir = dx > 0 ? 'right' : 'left';
  location.hash = '#/' + next;
}, { passive: true });

document.addEventListener('click', (e) => {
  if (swallowClick) { swallowClick = false; e.preventDefault(); return; }
  if (SEL.kind) {
    const row = e.target.closest('#view [data-sel]');
    if (row) {
      e.preventDefault(); // in selection mode a tap selects instead of playing or opening
      const id = +row.dataset.id;
      if (row.dataset.sel === SEL.kind) { SEL.ids.has(id) ? SEL.ids.delete(id) : SEL.ids.add(id); render(); }
      return;
    }
  }
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  // menu items close the dialog first; their action then runs from menu()
  Promise.resolve(act[el.dataset.act]?.(el.dataset, el, e)).catch((err) => toast(t('صار خطأ: ', 'Something went wrong: ') + err.message));
});
document.addEventListener('input', (e) => inputs[e.target.dataset?.input]?.(e.target));
document.addEventListener('change', (e) => changes[e.target.dataset?.change]?.(e.target));
// labels that open file pickers should also work from the keyboard
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-key-click]')) { e.preventDefault(); e.target.click(); }
  if (e.key === 'Escape' && $('player').classList.contains('open') && !dlg.open) closePlayer();
  else if (e.key === 'Escape' && SEL.kind && !dlg.open) { exitSel(); render(); }
});
// textareas save when the app goes to the background too (iOS may never fire change)
document.addEventListener('visibilitychange', () => { const el = document.activeElement; if (document.hidden && el?.dataset?.change) changes[el.dataset.change]?.(el); });

$('filePick').addEventListener('change', (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) loadFiles(fs); });
$('songPick').addEventListener('change', (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) addSongs(fs); });
document.addEventListener('dragover', (e) => { const d = e.target.closest?.('[data-drop]'); if (d) { e.preventDefault(); d.classList.add('over'); } });
document.addEventListener('dragleave', (e) => e.target.closest?.('[data-drop]')?.classList.remove('over'));
document.addEventListener('drop', (e) => {
  const d = e.target.closest?.('[data-drop]');
  if (!d) return;
  e.preventDefault();
  d.classList.remove('over');
  const fs = [...e.dataTransfer.files];
  if (fs.length) loadFiles(fs);
});
addEventListener('online', render);
addEventListener('offline', render);
addEventListener('hashchange', () => { if (dlg.open) dlg.close(''); exitSel(); render(); });

/* ---------- start ---------- */
applyTheme();
applyLang();
// put the icon sprite into the page once (from the offline cache after the first visit)
try {
  const svg = await (await fetch('icons.svg')).text();
  document.body.insertAdjacentHTML('afterbegin', svg.replace('<svg ', '<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden" ').replace(/<symbol id="/g, '<symbol id="i-'));
} catch {} // without icons the app still works
render();
Promise.all([db.all('songs'), db.all('lists')])
  .then(([songs, lists]) => { S.songs = songs; S.lists = lists; S.loaded = true; render(); })
  .catch((e) => toast(t('ما قدرت أفتح مكتبة الأغاني: ', "Couldn't open the music library: ") + e.message));
navigator.storage?.persist?.(); // asks the browser not to clear the songs when space runs low
navigator.serviceWorker?.register('sw.js');
// a home-screen app is resumed, not reopened, so look for a new version whenever it comes back
document.addEventListener('visibilitychange', () => { if (!document.hidden) navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {}); });
// a new version took over: reload once to show it, unless that would cut off a recording, a transcription or a song
const hadWorker = !!navigator.serviceWorker?.controller;
navigator.serviceWorker?.addEventListener('controllerchange', () => {
  if (hadWorker && TX.state !== 'working' && REC.state === 'idle' && P.audio.paused) location.reload();
});
