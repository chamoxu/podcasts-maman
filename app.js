// Mes podcasts de révision : documents -> audio (voix Google Chirp 3 HD), lus à la suite.
// Tout est stocké localement dans le navigateur (IndexedDB). Aucun serveur.

const CHUNK_MAX = 700;           // caractères par morceau audio (~45 s) : démarrage rapide
const SENTENCE_MAX = 300;        // phrase trop longue -> découpée
const PREFETCH = 4;              // morceaux préparés à l'avance (voix Google)
const PREFETCH_FREE = 10;        // voix gratuite : on prend plus d'avance (calcul sur l'appareil)
const KEEP_BEHIND = 3;           // voix gratuite : sons déjà écoutés gardés (le reste est effacé pour la place)
const FREE_VOICE = 'piper-siwis';
const CHARS_PER_SEC = 15;        // estimation de durée à 1×
const DEFAULT_VOICE = 'fr-FR-Chirp3-HD-Aoede';
const FREE_CHARS = 1_000_000;    // gratuit par mois chez Google (Chirp 3 HD)

const $ = (id) => document.getElementById(id);
const audio = $('audio');

// ---------- Stockage (IndexedDB) ----------
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('podcasts-maman', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('docs', { keyPath: 'id' });
      d.createObjectStore('audio');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    const r = fn(s);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const getAllDocs = () => tx('docs', 'readonly', (s) => s.getAll());
const putDoc = (doc) => tx('docs', 'readwrite', (s) => s.put(doc));
const delDocRow = (id) => tx('docs', 'readwrite', (s) => s.delete(id));
const getAudio = (k) => tx('audio', 'readonly', (s) => s.get(k));
const putAudio = (k, blob) => tx('audio', 'readwrite', (s) => s.put(blob, k));
async function delAudioFor(docId) {
  await tx('audio', 'readwrite', (s) => s.delete(IDBKeyRange.bound(docId + ':', docId + ':￿')));
}
const akey = (docId, i, voice) => `${docId}:${String(i).padStart(6, '0')}:${voice}`;

// ---------- Réglages ----------
const settings = {
  get key() { return localStorage.getItem('gkey') || ''; },
  set key(v) { localStorage.setItem('gkey', v.trim()); },
  get engine() { return localStorage.getItem('engine') || 'gratuit'; },
  set engine(v) { localStorage.setItem('engine', v); },
  get voice() { return this.engine === 'google' ? (localStorage.getItem('voice') || DEFAULT_VOICE) : FREE_VOICE; },
  set voice(v) { localStorage.setItem('voice', v); },
  get rate() { return parseFloat(localStorage.getItem('rate') || '1'); },
  set rate(v) { localStorage.setItem('rate', String(v)); },
};
function getPos() {
  try { return JSON.parse(localStorage.getItem('pos')) || null; } catch { return null; }
}
function setPos(p) { localStorage.setItem('pos', JSON.stringify(p)); }
function addUsage(n) {
  const m = new Date().toISOString().slice(0, 7);
  const u = JSON.parse(localStorage.getItem('usage') || '{}');
  u[m] = (u[m] || 0) + n;
  localStorage.setItem('usage', JSON.stringify(u));
}
function usageThisMonth() {
  const m = new Date().toISOString().slice(0, 7);
  return (JSON.parse(localStorage.getItem('usage') || '{}'))[m] || 0;
}

// Lien spécial : ...#cle=AIza... enregistre la clé puis la retire de l'adresse.
(function readKeyFromHash() {
  const m = location.hash.match(/(?:cle|key)=([^&]+)/);
  if (m) {
    settings.key = decodeURIComponent(m[1]);
    localStorage.setItem('engine', 'google');
    history.replaceState(null, '', location.pathname + location.search);
  }
})();

// ---------- Extraction de texte ----------
let pdfjs;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('./vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
}

async function extractPdf(file, onProgress) {
  const lib = await loadPdfjs();
  const pdf = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    let lines = [], line = '', lastY = null;
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const y = it.transform ? it.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2 && line) { lines.push(line); line = ''; }
      line += it.str;
      if (it.hasEOL) { lines.push(line); line = ''; }
      lastY = y;
    }
    if (line) lines.push(line);
    // enlève les numéros de page seuls
    lines = lines.map((l) => l.trim()).filter((l) => l && !/^(page\s*)?\d{1,4}(\s*\/\s*\d{1,4})?$/i.test(l));
    pages.push(lines.join('\n'));
    page.cleanup();
    if (onProgress) onProgress(p, pdf.numPages);
  }
  return { text: pages.join('\n'), pages: pdf.numPages };
}

async function extractDocx(file) {
  if (!window.mammoth) await loadScript('vendor/mammoth.browser.min.js');
  const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return { text: r.value };
}

async function extractTxt(file) {
  const buf = await file.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf);
  return { text };
}

// Nettoie le texte : recolle les lignes coupées et les mots coupés en fin de ligne.
function cleanText(raw) {
  let t = raw.replace(/\r/g, '').replace(/­/g, '').replace(/[ \t ]+/g, ' ');
  t = t.replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2');            // mot- \n suite
  // une fin de ligne sans ponctuation = même paragraphe,
  // sauf une ligne courte suivie d'une majuscule (probablement un titre)
  const lines = t.split('\n');
  t = '';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim(), next = (lines[i + 1] || '').trim();
    t += l;
    if (i === lines.length - 1) break;
    const ends = /[.!?:;»"”)]$/.test(l);
    const isTitle = l.length > 0 && l.length < 70 && /^[\p{Lu}\d]/u.test(next) && !/[,]$/.test(l);
    t += (!l || ends || isTitle) ? '\n' : ' ';
  }
  t = t.replace(/\n{2,}/g, '\n').replace(/ +/g, ' ');
  // puces et caractères qui se lisent mal
  t = t.replace(/[•▪●◦■□➢➤►✓✔]/g, ',').replace(/_{3,}|\.{4,}|-{3,}/g, ' ');
  return t.split('\n').map((s) => s.trim()).filter(Boolean).join('\n');
}

function splitLongSentence(s) {
  if (s.length <= SENTENCE_MAX) return [s];
  const out = [];
  let rest = s;
  while (rest.length > SENTENCE_MAX) {
    let cut = -1;
    for (const re of [/[,;:]\s/g, /\s/g]) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(rest)) && m.index < SENTENCE_MAX) cut = m.index + 1;
      if (cut > SENTENCE_MAX * 0.4) break;
    }
    if (cut <= 0) cut = SENTENCE_MAX;
    let piece = rest.slice(0, cut).trim().replace(/[,;:]$/, '');
    if (!/[.!?]$/.test(piece)) piece += '.';
    out.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// Découpe en morceaux d'environ CHUNK_MAX caractères, aux fins de phrases.
function chunkText(text) {
  const sentences = [];
  for (const para of text.split('\n')) {
    const parts = para.match(/[^.!?…]+(?:[.!?…]+["»”)]*|$)\s*/g) || [para];
    let p = parts.map((x) => x.trim()).filter(Boolean);
    // un paragraphe (titre) sans ponctuation : ajoute un point pour marquer une pause
    if (p.length && !/[.!?…:;»"”)]$/.test(p[p.length - 1])) p[p.length - 1] += '.';
    for (const s of p) sentences.push(...splitLongSentence(s));
  }
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length + 1 > CHUNK_MAX) { chunks.push(cur); cur = ''; }
    cur = cur ? cur + ' ' + s : s;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

// ---------- Voix (Google Cloud Text-to-Speech) ----------
class TTSError extends Error {}

// --- voix gratuite (Piper, dans un Web Worker) ---
let worker, wid = 0;
const pending = new Map();
let onVoiceProgress = null;
function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./tts-worker.js?v=3', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { if (onVoiceProgress) onVoiceProgress(m); return; }
      if (m.type === 'ready') { if (onVoiceProgress) onVoiceProgress({ ready: true }); return; }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new TTSError('Problème avec la voix : ' + m.error));
      else p.resolve(m.wav ? new Blob([m.wav], { type: 'audio/wav' }) : null);
    };
    worker.onerror = (e) => {
      console.error(e);
      for (const p of pending.values()) p.reject(new TTSError('La voix gratuite ne fonctionne pas sur ce navigateur. Essaie Chrome ou Safari à jour.'));
      pending.clear(); worker = null;
    };
  }
  return worker;
}
function freeSynth(text, warmup = false) {
  return new Promise((resolve, reject) => {
    const id = ++wid;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, text, warmup });
  });
}

async function synthesize(text, voice = settings.voice) {
  if (voice === FREE_VOICE) return freeSynth(text);
  return googleSynth(text, voice);
}
async function googleSynth(text, voice) {
  if (!settings.key) throw new TTSError('Il manque la clé Google (voir ⚙️ Réglages), ou choisis la voix gratuite.');
  const body = {
    input: { text },
    voice: { languageCode: voice.slice(0, 5), name: voice },
    audioConfig: { audioEncoding: 'MP3' },
  };
  let r;
  try {
    r = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize?key=' + encodeURIComponent(settings.key), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new TTSError('Pas de connexion internet. Le son sera préparé dès que la connexion revient.');
  }
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.json()).error.message; } catch {}
    console.warn('TTS error', r.status, msg);
    if (r.status === 400 && /API key/i.test(msg)) throw new TTSError('La clé de la voix ne marche pas. Vérifie les réglages ⚙️.');
    if (r.status === 403) throw new TTSError('La clé de la voix est refusée (403). Gaël doit vérifier la clé Google.');
    if (r.status === 429) throw new TTSError('Trop de demandes en même temps, nouvel essai dans un instant…');
    throw new TTSError('Erreur de la voix (' + r.status + ') : ' + msg);
  }
  const j = await r.json();
  addUsage(text.length);
  const bin = atob(j.audioContent);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'audio/mpeg' });
}

const inflight = new Map();
async function getChunkAudio(doc, i) {
  const voice = settings.voice;
  const k = akey(doc.id, i, voice);
  const cached = await getAudio(k);
  if (cached) return cached;
  if (inflight.has(k)) return inflight.get(k);
  const p = (async () => {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const blob = await synthesize(doc.chunks[i], voice);
        await putAudio(k, blob);
        return blob;
      } catch (e) {
        lastErr = e;
        if (!/Trop de demandes|connexion/.test(e.message)) break;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
    throw lastErr;
  })();
  inflight.set(k, p);
  try { return await p; } finally { inflight.delete(k); }
}

// ---------- État de lecture ----------
let docs = [];                // triés par ordre
let cur = null;               // { docId, chunk }
let playing = false;
let currentUrl = null;
let loadToken = 0;

const docById = (id) => docs.find((d) => d.id === id);
function sortDocs() { docs.sort((a, b) => a.order - b.order); }

function fmt(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function estSeconds(chars) { return chars / CHARS_PER_SEC; }
function charsBefore(doc, i) {
  let n = 0;
  for (let k = 0; k < i; k++) n += doc.chunks[k].length;
  return n;
}

function setStatus(msg, isError = false) {
  const el = $('status');
  el.textContent = msg || '';
  el.classList.toggle('error', !!isError);
}

function updateNow() {
  const doc = cur && docById(cur.docId);
  if (!doc) {
    $('nowTitle').textContent = 'Rien en cours';
    $('nowSub').textContent = docs.length ? 'Appuie sur ▶ pour commencer' : 'Ajoute un document pour commencer';
    $('nowText').textContent = '';
    $('tCur').textContent = '0:00'; $('tTot').textContent = '0:00';
    $('seek').value = 0;
    return;
  }
  const idx = docs.indexOf(doc) + 1;
  $('nowTitle').textContent = doc.name;
  $('nowSub').textContent = `Document ${idx} sur ${docs.length} · partie ${cur.chunk + 1} sur ${doc.chunks.length}`;
  $('nowText').textContent = doc.chunks[cur.chunk] || '';
  updateTime();
}

function updateTime() {
  const doc = cur && docById(cur.docId);
  if (!doc) return;
  const chunkLen = doc.chunks[cur.chunk].length;
  const frac = audio.duration ? Math.min(1, audio.currentTime / audio.duration) : 0;
  const doneChars = charsBefore(doc, cur.chunk) + frac * chunkLen;
  $('tCur').textContent = fmt(estSeconds(doneChars));
  $('tTot').textContent = fmt(estSeconds(doc.totalChars));
  if (!seeking) $('seek').value = Math.round((doneChars / doc.totalChars) * 1000);
}

function mediaSession() {
  if (!('mediaSession' in navigator)) return;
  const doc = cur && docById(cur.docId);
  if (doc) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: doc.name,
      artist: `Partie ${cur.chunk + 1} / ${doc.chunks.length}`,
      album: 'Mes podcasts de révision',
      artwork: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }],
    });
  }
}

function saveProgress() {
  if (!cur) return;
  setPos({ docId: cur.docId, chunk: cur.chunk, time: audio.currentTime || 0 });
  const doc = docById(cur.docId);
  if (doc && cur.chunk > (doc.maxChunk ?? -1)) { doc.maxChunk = cur.chunk; putDoc(doc); renderList(); }
}

async function loadChunk(docId, chunk, startTime = 0, autoplay = true) {
  const doc = docById(docId);
  if (!doc) return;
  const token = ++loadToken;
  cur = { docId, chunk };
  updateNow(); mediaSession(); renderListCurrent();
  setStatus('Préparation de la voix…');
  let blob;
  try {
    blob = await getChunkAudio(doc, chunk);
  } catch (e) {
    if (token !== loadToken) return;
    setStatus(e.message, true);
    playing = false; updatePlayBtn();
    return;
  }
  if (token !== loadToken) return;
  setStatus('');
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = URL.createObjectURL(blob);
  audio.src = currentUrl;
  audio.playbackRate = settings.rate;
  audio.preservesPitch = true;
  const onMeta = () => {
    audio.removeEventListener('loadedmetadata', onMeta);
    if (startTime && startTime < audio.duration) audio.currentTime = startTime;
    audio.playbackRate = settings.rate;
  };
  audio.addEventListener('loadedmetadata', onMeta);
  saveProgress();
  if (autoplay) {
    try { await audio.play(); playing = true; } catch (e) { playing = false; console.warn(e); }
  }
  updatePlayBtn();
  prefetch();
}

// Prépare les morceaux suivants (même s'ils sont dans le document d'après).
let prefetching = false;
async function prefetch() {
  if (prefetching || !cur) return;
  prefetching = true;
  try {
    let pos = { ...cur };
    const ahead = settings.voice === FREE_VOICE ? PREFETCH_FREE : PREFETCH;
    for (let n = 0; n < ahead; n++) {
      pos = nextPos(pos);
      if (!pos) break;
      try { await getChunkAudio(docById(pos.docId), pos.chunk); } catch { break; }
    }
  } finally { prefetching = false; }
  pruneAudio();
}

// Voix gratuite : on efface les sons trop loin derrière (ils se recalculent gratuitement)
async function pruneAudio() {
  if (settings.voice !== FREE_VOICE || !cur) return;
  const keep = new Set();
  let p = { ...cur };
  for (let n = 0; n <= PREFETCH_FREE + 1 && p; n++) { keep.add(akey(p.docId, p.chunk, FREE_VOICE)); p = nextPos(p); }
  const doc = docById(cur.docId);
  for (let i = Math.max(0, cur.chunk - KEEP_BEHIND); i < cur.chunk; i++) keep.add(akey(doc.id, i, FREE_VOICE));
  const keys = await tx('audio', 'readonly', (s) => s.getAllKeys());
  const del = (keys || []).filter((k) => !keep.has(k));
  if (del.length) await tx('audio', 'readwrite', (s) => { del.forEach((k) => s.delete(k)); });
}

function nextPos(p) {
  const doc = docById(p.docId);
  if (!doc) return null;
  if (p.chunk + 1 < doc.chunks.length) return { docId: doc.id, chunk: p.chunk + 1 };
  const nd = docs[docs.indexOf(doc) + 1];
  return nd ? { docId: nd.id, chunk: 0 } : null;
}

audio.addEventListener('ended', () => {
  const n = cur && nextPos(cur);
  if (n) {
    const finished = docById(cur.docId);
    if (n.docId !== cur.docId && finished) { finished.maxChunk = finished.chunks.length; putDoc(finished); }
    loadChunk(n.docId, n.chunk, 0, true);
  } else {
    if (cur) { const d = docById(cur.docId); if (d) { d.maxChunk = d.chunks.length; putDoc(d); } }
    playing = false; updatePlayBtn(); renderList();
    setStatus('🎉 Tout est écouté ! Ajoute d\'autres documents pour continuer.');
  }
});
let lastSave = 0;
audio.addEventListener('timeupdate', () => {
  updateTime();
  if (Date.now() - lastSave > 4000) { lastSave = Date.now(); saveProgress(); }
});
audio.addEventListener('pause', () => { playing = false; updatePlayBtn(); saveProgress(); });
audio.addEventListener('play', () => { playing = true; updatePlayBtn(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) saveProgress(); });

function updatePlayBtn() {
  $('btnPlay').textContent = playing ? '⏸' : '▶';
  $('btnPlay').setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}

async function togglePlay() {
  if (playing) { audio.pause(); return; }
  if (audio.src && cur && docById(cur.docId)) {
    try { await audio.play(); } catch (e) { console.warn(e); }
    return;
  }
  // reprise depuis la dernière position, sinon début de la liste
  const p = getPos();
  if (p && docById(p.docId) && p.chunk < docById(p.docId).chunks.length) return loadChunk(p.docId, p.chunk, p.time, true);
  const first = docs.find((d) => (d.maxChunk ?? -1) < d.chunks.length) || docs[0];
  if (first) loadChunk(first.id, 0, 0, true);
}

async function skip(sec) {
  if (!cur) return;
  const t = (audio.currentTime || 0) + sec;
  if (sec < 0 && t < 0) {
    // revient au morceau précédent
    const doc = docById(cur.docId);
    if (cur.chunk > 0) {
      const wasPlaying = playing;
      await loadChunk(doc.id, cur.chunk - 1, 0, wasPlaying);
      const go = () => { audio.currentTime = Math.max(0, audio.duration + t); };
      if (audio.duration) go(); else audio.addEventListener('loadedmetadata', go, { once: true });
    } else audio.currentTime = 0;
    return;
  }
  if (audio.duration && t >= audio.duration) { audio.currentTime = audio.duration - 0.05; return; }
  audio.currentTime = Math.max(0, t);
}

$('btnPlay').onclick = togglePlay;
$('btnPrev').onclick = () => skip(-30);
$('btnNext').onclick = () => skip(30);
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', togglePlay);
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('seekbackward', () => skip(-30));
  ms.setActionHandler('seekforward', () => skip(30));
  try {
    ms.setActionHandler('previoustrack', () => skip(-30));
    ms.setActionHandler('nexttrack', () => { const n = cur && nextPos(cur); if (n) loadChunk(n.docId, n.chunk, 0, playing); });
  } catch {}
}

// Barre d'avancement : saute à un endroit du document
let seeking = false;
$('seek').addEventListener('input', () => { seeking = true; });
$('seek').addEventListener('change', () => {
  seeking = false;
  const doc = cur && docById(cur.docId);
  if (!doc) return;
  const target = ($('seek').value / 1000) * doc.totalChars;
  let acc = 0;
  for (let i = 0; i < doc.chunks.length; i++) {
    if (acc + doc.chunks[i].length >= target || i === doc.chunks.length - 1) {
      const frac = (target - acc) / doc.chunks[i].length;
      if (i === cur.chunk && audio.duration) audio.currentTime = frac * audio.duration;
      else loadChunk(doc.id, i, 0, playing || true);
      return;
    }
    acc += doc.chunks[i].length;
  }
});

// Vitesse
function renderSpeed() {
  document.querySelectorAll('.speed').forEach((b) => b.classList.toggle('active', parseFloat(b.dataset.rate) === settings.rate));
}
document.querySelectorAll('.speed').forEach((b) => b.addEventListener('click', () => {
  settings.rate = parseFloat(b.dataset.rate);
  audio.playbackRate = settings.rate;
  renderSpeed();
}));

// ---------- Liste ----------
function docProgress(d) {
  const m = d.maxChunk ?? -1;
  if (m >= d.chunks.length) return 1;
  if (m < 0) return 0;
  return charsBefore(d, m) / d.totalChars;
}
function renderListCurrent() {
  document.querySelectorAll('#list li').forEach((li) => li.classList.toggle('current', !!cur && li.dataset.id === cur.docId));
}
function renderList() {
  const ol = $('list');
  ol.innerHTML = '';
  $('emptyList').hidden = docs.length > 0;
  let total = 0, left = 0;
  docs.forEach((d, i) => {
    total += d.totalChars;
    const prog = docProgress(d);
    left += d.totalChars * (1 - prog);
    const li = document.createElement('li');
    li.dataset.id = d.id;
    const pct = Math.round(prog * 100);
    li.innerHTML = `
      <div class="name"></div>
      <div class="meta">≈ ${fmt(estSeconds(d.totalChars))} d'écoute${d.pages ? ` · ${d.pages} pages` : ''} · ${pct === 100 ? '✅ écouté' : pct + ' % écouté'}</div>
      <div class="bar"><div style="width:${pct}%"></div></div>
      <div class="actions">
        <button data-a="play">▶ Écouter depuis le début</button>
        <button data-a="up" ${i === 0 ? 'disabled' : ''} aria-label="Monter">⬆️</button>
        <button data-a="down" ${i === docs.length - 1 ? 'disabled' : ''} aria-label="Descendre">⬇️</button>
        <button data-a="del" class="del">🗑 Supprimer</button>
      </div>`;
    li.querySelector('.name').textContent = `${i + 1}. ${d.name}`;
    li.querySelector('[data-a=play]').onclick = () => loadChunk(d.id, 0, 0, true);
    li.querySelector('[data-a=up]').onclick = () => moveDoc(i, -1);
    li.querySelector('[data-a=down]').onclick = () => moveDoc(i, 1);
    li.querySelector('[data-a=del]').onclick = () => deleteDoc(d);
    ol.appendChild(li);
  });
  $('totals').textContent = docs.length
    ? `Au total ≈ ${fmt(estSeconds(total))} d'écoute, il reste ≈ ${fmt(estSeconds(left) / settings.rate)} à la vitesse choisie.`
    : '';
  renderListCurrent();
}
async function moveDoc(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= docs.length) return;
  const a = docs[i], b = docs[j];
  [a.order, b.order] = [b.order, a.order];
  await putDoc(a); await putDoc(b);
  sortDocs(); renderList(); updateNow();
}
async function deleteDoc(d) {
  if (!confirm(`Supprimer « ${d.name} » de la liste ?`)) return;
  if (cur && cur.docId === d.id) { audio.pause(); audio.removeAttribute('src'); cur = null; localStorage.removeItem('pos'); }
  await delDocRow(d.id);
  await delAudioFor(d.id);
  docs = docs.filter((x) => x.id !== d.id);
  renderList(); updateNow();
}

// ---------- Import ----------
function importStatus(msg, isError = false) {
  const el = $('importStatus');
  el.textContent = msg; el.classList.toggle('error', isError);
}
async function addDoc(name, rawText, extra = {}) {
  const text = cleanText(rawText);
  if (text.replace(/\s/g, '').length < 20) throw new Error(`« ${name} » ne contient pas de texte lisible (c'est peut-être un scan / une photo).`);
  const chunks = chunkText(text);
  const doc = {
    id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())),
    name, chunks,
    totalChars: chunks.reduce((n, c) => n + c.length, 0),
    order: docs.length ? docs[docs.length - 1].order + 1 : 1,
    addedAt: Date.now(),
    maxChunk: -1,
    ...extra,
  };
  await putDoc(doc);
  docs.push(doc); sortDocs();
  return doc;
}

$('fileInput').addEventListener('change', async (e) => {
  const files = [...e.target.files].sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
  e.target.value = '';
  const errors = [];
  let added = 0;
  for (const [n, f] of files.entries()) {
    const label = files.length > 1 ? `(${n + 1}/${files.length}) ` : '';
    importStatus(`${label}Lecture de « ${f.name} »…`);
    try {
      const ext = f.name.split('.').pop().toLowerCase();
      let r;
      if (ext === 'pdf') r = await extractPdf(f, (p, t) => importStatus(`${label}Lecture de « ${f.name} » : page ${p}/${t}`));
      else if (ext === 'docx') r = await extractDocx(f);
      else if (ext === 'doc') throw new Error(`« ${f.name} » est un ancien fichier Word (.doc). Ouvre-le dans Word et enregistre-le en .docx ou en PDF.`);
      else r = await extractTxt(f);
      await addDoc(f.name.replace(/\.[^.]+$/, ''), r.text, r.pages ? { pages: r.pages } : {});
      added++;
      renderList();
    } catch (err) {
      console.error(err);
      errors.push(err.message || `Impossible de lire « ${f.name} ».`);
    }
  }
  importStatus([added ? `✅ ${added} document${added > 1 ? 's' : ''} ajouté${added > 1 ? 's' : ''} à la liste.` : '', ...errors].join(' '), errors.length > 0);
  updateNow();
});

$('btnPaste').onclick = async () => {
  const text = $('pasteText').value;
  const name = $('pasteTitle').value.trim() || `Texte du ${new Date().toLocaleDateString('fr-FR')}`;
  try {
    await addDoc(name, text);
    $('pasteText').value = ''; $('pasteTitle').value = '';
    importStatus('✅ Texte ajouté à la liste.');
    renderList(); updateNow();
  } catch (e) { importStatus(e.message, true); }
};

// progression du téléchargement de la voix gratuite (une seule fois)
onVoiceProgress = (m) => {
  if (m.ready) { if (/Téléchargement|Installation/.test($('status').textContent)) setStatus('Préparation de la voix…'); return; }
  if (m.preparing) setStatus('Installation de la voix…');
  else setStatus(`Téléchargement de la voix (une seule fois, ${Math.round(m.total / 1e6)} Mo) : ${Math.round(100 * m.loaded / m.total)} %`);
};

// ---------- Réglages ----------
const FALLBACK_VOICES = [
  ['fr-FR-Chirp3-HD-Aoede', 'Aoede (femme)'], ['fr-FR-Chirp3-HD-Kore', 'Kore (femme)'],
  ['fr-FR-Chirp3-HD-Leda', 'Leda (femme)'], ['fr-FR-Chirp3-HD-Charon', 'Charon (homme)'],
  ['fr-FR-Chirp3-HD-Puck', 'Puck (homme)'], ['fr-FR-Chirp3-HD-Orus', 'Orus (homme)'],
];
async function loadVoices() {
  const sel = $('voiceSelect');
  let list = FALLBACK_VOICES;
  if (settings.key) {
    try {
      const r = await fetch('https://texttospeech.googleapis.com/v1/voices?languageCode=fr-FR&key=' + encodeURIComponent(settings.key));
      if (r.ok) {
        const j = await r.json();
        const v = (j.voices || []).filter((x) => x.name.startsWith('fr-FR-Chirp3-HD-'));
        if (v.length) list = v.map((x) => [x.name, `${x.name.replace('fr-FR-Chirp3-HD-', '')} (${x.ssmlGender === 'FEMALE' ? 'femme' : 'homme'})`])
          .sort((a, b) => a[1].localeCompare(b[1]));
      }
    } catch {}
  }
  sel.innerHTML = '';
  for (const [v, label] of list) {
    const o = document.createElement('option'); o.value = v; o.textContent = label; sel.appendChild(o);
  }
  if (![...sel.options].some((o) => o.value === settings.voice)) {
    const o = document.createElement('option'); o.value = settings.voice; o.textContent = settings.voice; sel.appendChild(o);
  }
  sel.value = settings.voice;
}
function showEngine() {
  const g = document.querySelector('input[name=engine]:checked').value === 'google';
  $('googleBox').hidden = !g;
}
document.querySelectorAll('input[name=engine]').forEach((r) => r.addEventListener('change', showEngine));
$('btnSettings').onclick = async () => {
  $('keyInput').value = settings.key;
  document.querySelector(`input[name=engine][value=${settings.engine}]`).checked = true;
  showEngine();
  const u = usageThisMonth();
  $('usage').textContent = `Voix Google ce mois-ci : ${u.toLocaleString('fr-FR')} caractères (gratuit jusqu'à ${FREE_CHARS.toLocaleString('fr-FR')}).`;
  $('settings').showModal();
  await loadVoices();
};
let testAudio;
$('btnTestVoice').onclick = async () => {
  const k = $('keyInput').value.trim();
  if (k) settings.key = k;
  const g = document.querySelector('input[name=engine]:checked').value === 'google';
  try {
    $('btnTestVoice').disabled = true;
    const b = await synthesize('Bonjour ! Voici la voix qui va te lire tes documents de révision. Bon courage pour le concours !', g ? $('voiceSelect').value : FREE_VOICE);
    if (testAudio) testAudio.pause();
    testAudio = new Audio(URL.createObjectURL(b));
    testAudio.play();
  } catch (e) { alert(e.message); } finally { $('btnTestVoice').disabled = false; }
};
$('btnSaveSettings').onclick = () => {
  settings.key = $('keyInput').value;
  const before = settings.voice;
  settings.engine = document.querySelector('input[name=engine]:checked').value;
  if (settings.engine === 'google') localStorage.setItem('voice', $('voiceSelect').value);
  const changedVoice = settings.voice !== before;
  $('settings').close();
  $('setup').hidden = settings.engine !== 'google' || !!settings.key;
  if (changedVoice && cur) loadChunk(cur.docId, cur.chunk, 0, playing);
};

// ---------- Démarrage ----------
(async function init() {
  if (navigator.storage && navigator.storage.persist) { try { await navigator.storage.persist(); } catch {} }
  docs = await getAllDocs(); sortDocs();
  $('setup').hidden = settings.engine !== 'google' || !!settings.key;
  renderSpeed(); renderList();
  const p = getPos();
  if (p && docById(p.docId) && p.chunk < docById(p.docId).chunks.length) {
    cur = { docId: p.docId, chunk: p.chunk };
    updateNow();
    $('nowSub').textContent += ' · appuie sur ▶ pour reprendre';
  } else updateNow();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();

// Pour les tests
window.__podcast = { cleanText, chunkText, splitLongSentence };
