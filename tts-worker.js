// Voix gratuite : Piper (voix neuronale libre) qui tourne directement dans le navigateur.
// Reçoit {id, text} -> renvoie {id, wav} (ArrayBuffer WAV 22 kHz mono).
import * as ort from './vendor/ort/ort.wasm.min.mjs';
import { createPiperPhonemize } from './vendor/piper/piper_phonemize.mjs';

const BASE = new URL('./', import.meta.url).href;
const MODEL = BASE + 'voix/fr_FR-siwis-medium.onnx';
const CONFIG = BASE + 'voix/fr_FR-siwis-medium.onnx.json';
const MODEL_CACHE = 'voix-modele-v1';

ort.env.wasm.wasmPaths = BASE + 'vendor/ort/';
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

let ready = null;
let session, config;

async function fetchWithProgress(url) {
  // garde le modèle (63 Mo) dans le cache pour ne le télécharger qu'une fois
  const cache = await caches.open(MODEL_CACHE);
  const hit = await cache.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok) throw new Error('Téléchargement de la voix impossible (' + res.status + ')');
  const total = +(res.headers.get('Content-Length') || 63149190);
  const reader = res.body.getReader();
  const parts = [];
  let loaded = 0, lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    if (Date.now() - lastPost > 300) {
      lastPost = Date.now();
      self.postMessage({ type: 'progress', loaded, total });
    }
  }
  const blob = new Blob(parts);
  try { await cache.put(url, new Response(blob)); } catch (e) { console.warn('cache', e); }
  return blob.arrayBuffer();
}

function init() {
  if (!ready) ready = (async () => {
    config = await (await fetch(CONFIG)).json();
    const buf = await fetchWithProgress(MODEL);
    self.postMessage({ type: 'progress', loaded: 1, total: 1, preparing: true });
    session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
    self.postMessage({ type: 'ready' });
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

// Phonétisation (espeak-ng). Un module neuf à chaque fois : c'est le plus sûr.
async function phonemize(text) {
  return new Promise((resolve, reject) => {
    let done = false;
    createPiperPhonemize({
      print: (data) => {
        if (done) return;
        try { done = true; resolve(JSON.parse(data).phoneme_ids); } catch (e) { reject(e); }
      },
      printErr: (m) => console.warn('phonemize:', m),
      locateFile: (url) => BASE + 'vendor/piper/' + url.split('/').pop(),
    }).then((module) => {
      module.callMain(['-l', config.espeak.voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
      if (!done) setTimeout(() => { if (!done) reject(new Error('phonemize: pas de résultat')); }, 5000);
    }, reject);
  });
}

async function speakSentence(text) {
  const ids = await phonemize(text);
  if (!ids || !ids.length) return new Float32Array(0);
  const inf = config.inference;
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale, inf.length_scale, inf.noise_w]), [3]),
  };
  if (session.inputNames.includes('sid')) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const out = await session.run(feeds);
  return out[session.outputNames[0]].data;
}

function splitSentences(text) {
  const parts = text.match(/[^.!?…;:]+(?:[.!?…;:]+["»”)]*|$)\s*/g) || [text];
  const out = [];
  let cur = '';
  for (const p of parts.map((s) => s.trim()).filter(Boolean)) {
    // regroupe les très petits morceaux
    if (cur && (cur.length + p.length) < 120) cur += ' ' + p;
    else { if (cur) out.push(cur); cur = p; }
  }
  if (cur) out.push(cur);
  return out;
}

function toWav(chunks, sampleRate) {
  const pause = Math.round(sampleRate * 0.22);
  const len = chunks.reduce((n, c) => n + c.length + pause, 0);
  const view = new DataView(new ArrayBuffer(44 + len * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); view.setUint32(4, 36 + len * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); w(36, 'data'); view.setUint32(40, len * 2, true);
  let p = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) {
      const v = Math.max(-1, Math.min(1, c[i]));
      view.setInt16(p, v < 0 ? v * 32768 : v * 32767, true); p += 2;
    }
    p += pause * 2;
  }
  return view.buffer;
}

// une seule synthèse à la fois
let queue = Promise.resolve();
self.onmessage = (e) => {
  const { id, text, warmup } = e.data;
  queue = queue.then(async () => {
    try {
      await init();
      if (warmup) { self.postMessage({ id, ok: true }); return; }
      const pcm = [];
      for (const s of splitSentences(text)) pcm.push(await speakSentence(s));
      const wav = toWav(pcm, config.audio.sample_rate);
      self.postMessage({ id, wav }, [wav]);
    } catch (err) {
      console.error(err);
      self.postMessage({ id, error: String(err && err.message || err) });
    }
  });
};
