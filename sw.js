// Lumen Play - service worker: guarda o app e toca os vídeos do Drive em pedaços.
const C = 'lp-app-v4';
const APP = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const PED = 4 * 1024 * 1024;
let CFG = null;
const MEM = new Map(); // pedaços em memória (ultimos usados)

self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(APP)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => /^lp-app-/.test(k) && k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data && e.data.tipo === 'cfg') CFG = { url: e.data.url, k: e.data.k }; });

async function cfg() {
  if (CFG && CFG.url) return CFG;
  const r = await (await caches.open('lp-cfg')).match('/cfg');
  if (r) CFG = await r.json();
  return CFG;
}
function b64(s) { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }

async function pedaco(id, n) {
  const k = id + ':' + n;
  if (MEM.has(k)) { const v = MEM.get(k); MEM.delete(k); MEM.set(k, v); return v; }
  const p = (async () => {
    const off = await (await caches.open('lp-off')).match('/off/' + id + '/' + n);
    if (off) return { total: +off.headers.get('x-total'), bytes: new Uint8Array(await off.arrayBuffer()) };
    const c = await cfg();
    if (!c || !c.url) throw new Error('sem ponte');
    let err;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(c.url + '?a=chunk&k=' + encodeURIComponent(c.k) + '&id=' + encodeURIComponent(id) + '&ini=' + (n * PED) + '&len=' + PED, { redirect: 'follow' });
        const j = await r.json();
        if (j.erro) throw new Error(j.erro);
        return { total: j.total, bytes: b64(j.b64) };
      } catch (x) { err = x; await new Promise(r => setTimeout(r, 700 * (i + 1))); }
    }
    throw err;
  })();
  MEM.set(k, p);
  p.catch(() => MEM.delete(k));
  while (MEM.size > 10) MEM.delete(MEM.keys().next().value);
  return p;
}

async function servir(req, id) {
  const range = req.headers.get('range') || 'bytes=0-';
  const m = /bytes=(\d+)-(\d*)/.exec(range) || [0, '0', ''];
  const ini = +m[1], n = Math.floor(ini / PED);
  const p = await pedaco(id, n);
  const total = p.total;
  if (ini >= total) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + total } });
  // já pede os próximos para não travar
  const ult = Math.floor((total - 1) / PED);
  for (let i = 1; i <= 2; i++) if (n + i <= ult) pedaco(id, n + i).catch(() => {});
  const desl = ini - n * PED;
  let fimPedido = m[2] ? +m[2] : total - 1;
  const fimPedaco = n * PED + p.bytes.length - 1;
  const fim = Math.min(fimPedido, fimPedaco, total - 1);
  const corpo = p.bytes.subarray(desl, desl + (fim - ini + 1));
  return new Response(corpo, { status: 206, headers: {
    'Content-Type': 'video/mp4', 'Content-Length': String(corpo.length), 'Accept-Ranges': 'bytes',
    'Content-Range': 'bytes ' + ini + '-' + fim + '/' + total } });
}

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin === location.origin) {
    const m = u.pathname.match(/\/v\/([\w-]+)\.mp4$/);
    if (m) { e.respondWith(servir(e.request, m[1]).catch(() => new Response('', { status: 503 }))); return; }
    if (e.request.method !== 'GET') return;
    // rede primeiro (sempre a versão nova), guarda cópia para usar sem internet
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(x => {
      if (x.ok) { const cp = x.clone(); caches.open(C).then(c => c.put(e.request, cp)); }
      return x;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })));
  }
});
