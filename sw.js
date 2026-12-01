/* Satu Titik - service worker
   Tujuan: aplikasi tetap bisa dibuka tanpa internet, tapi unduhan awal kecil.
   - File inti (index.html, ikon, manifest) disimpan saat pemasangan.
   - Musik (folder media/) diunduh di latar belakang setelah aplikasi terbuka
     (halaman mengirim pesan "precache-media"), lalu dibaca dari cache saat offline.
   - Berkas menu (assets/menu-*.txt) disimpan di belakang layar setelah aplikasi terbuka
     (halaman mengirim pesan "precache-menus"), supaya semua menu bisa dibuka tanpa internet.
   - Naikkan VERSION setiap kali file inti atau daftar media berubah. */
const VERSION = "v13";
const CORE = "satutitik-core-" + VERSION;
const MEDIA = "satutitik-media-" + VERSION;
const SDK = "satutitik-sdk-" + VERSION;
const MENU = "satutitik-menu";   /* sengaja tidak ikut VERSION: tiap berkas ditandai sidik isinya (?h=), jadi hanya yang berubah yang diunduh ulang */
const KEEP = [CORE, MEDIA, SDK, MENU];
const MENU_PATH = /\/assets\/menu-[a-z-]+\.txt$/;

const CORE_FILES = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "kebijakan-privasi.html",
  "icon-192.png",
  "icon-512.png",
  "icon-512-maskable.png",
  "apple-touch-icon.png",
  "favicon-64.png"
];
const MEDIA_FILES = [];   /* tidak ada musik latar yang diunduh lagi */

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CORE)
      .then(c => Promise.allSettled(CORE_FILES.map(u => c.add(new Request(u, {cache: "reload"})))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => !KEEP.includes(k) && !k.startsWith("satutitik-fx-")).map(k => caches.delete(k))))   /* satutitik-fx-* milik menu Lari & Jelajah (paket animasi), jangan dihapus */
      .then(() => self.clients.claim())
  );
});

/* unduh media satu per satu agar tidak membebani jaringan sekaligus; yang sudah ada dilewati */
async function precacheMedia(){
  const c = await caches.open(MEDIA);
  for(const u of MEDIA_FILES){
    try{
      if(await c.match(u)) continue;
      const r = await fetch(u, {cache: "reload"});
      if(r && r.status === 200) await c.put(u, r);
    }catch(err){ /* offline atau gagal: dicoba lagi pada kunjungan berikutnya */ }
  }
}
/* ===== berkas menu ===== */
const menuJobs = {};   /* satu unduhan saja per alamat walau diminta dari dua tempat sekaligus */
const menuRes = body => new Response(body, {headers: {"Content-Type": "text/plain; charset=utf-8"}});
async function sidik(body){
  const d = await crypto.subtle.digest("SHA-256", body);
  return Array.from(new Uint8Array(d).slice(0, 8), b => b.toString(16).padStart(2, "0")).join("");
}
/* ambil dari jaringan. Disimpan hanya bila isinya cocok dengan sidik yang diminta, supaya versi lama tidak tersimpan
   sebagai versi baru saat unggahan belum lengkap; setelah tersimpan, versi lain dari berkas yang sama dibuang. */
function menuNet(url){
  if(!menuJobs[url]) menuJobs[url] = (async () => {
    const ctl = new AbortController(); let timer = 0;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), 30000); };   /* putus bila 30 detik tanpa data sama sekali */
    try{
      alive();
      const r = await fetch(url, {cache: "no-cache", signal: ctl.signal});
      if(r.status !== 200) return null;
      const reader = r.body.getReader(), parts = [];
      for(;;){ alive(); const x = await reader.read(); if(x.done) break; parts.push(x.value); }
      const body = await new Blob(parts).arrayBuffer(), u = new URL(url), h = u.searchParams.get("h");
      try{
        const c = await caches.open(MENU);
        if(!h || await sidik(body) === h){
          await c.put(url, menuRes(body));
          for(const k of await c.keys()){ const o = new URL(k.url); if(o.href !== u.href && o.pathname === u.pathname) await c.delete(k); }
        } else if(!(await c.match(url, {ignoreSearch: true}))){
          await c.put(u.origin + u.pathname, menuRes(body));   /* belum ada salinan apa pun: simpan sebagai cadangan offline, bukan sebagai versi resmi */
        }
      }catch(err){ /* penyimpanan penuh: tetap dipakai, hanya tidak disimpan */ }
      return body;
    }catch(err){ return null; }
    finally{ clearTimeout(timer); delete menuJobs[url]; }
  })();
  return menuJobs[url];
}
async function menuFetch(e){
  const url = e.request.url, c = await caches.open(MENU);
  if(new URL(url).searchParams.has("h")){ const hit = await c.match(url); if(hit) return hit; }
  const old = await c.match(url, {ignoreSearch: true});   /* versi sebelumnya, untuk cadangan */
  const net = menuNet(url).then(body => body ? menuRes(body) : null);
  e.waitUntil(net);
  if(!old) return (await net) || Response.error();
  /* ada cadangan: jangan menahan pengguna terlalu lama di jaringan lambat */
  return (await Promise.race([net, new Promise(done => setTimeout(() => done(null), 8000))])) || old;
}
async function precacheMenus(urls){
  const c = await caches.open(MENU);
  for(const x of Array.isArray(urls) ? urls : []){
    try{
      const u = new URL(x, self.location.href);
      if(u.origin !== self.location.origin || !MENU_PATH.test(u.pathname)) continue;
      if(u.searchParams.has("h") && await c.match(u.href)) continue;
      await menuNet(u.href);
    }catch(err){ /* offline atau gagal: dicoba lagi pada kunjungan berikutnya */ }
  }
}
self.addEventListener("message", e => {
  if(e.data && e.data.type === "precache-menus") e.waitUntil(precacheMenus(e.data.urls));
  if(e.data === "precache-media") e.waitUntil(precacheMedia());
  if(e.data === "skip-waiting") self.skipWaiting();
});

/* balas permintaan Range (video/audio) dari file utuh di cache */
async function rangeFromCache(req, res){
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") || "");
  if(!m) return res;
  const buf = await res.arrayBuffer(), size = buf.byteLength;
  let start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  let end = m[1] === "" || m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if(start >= size || start > end){
    return new Response(null, {status: 416, headers: {"Content-Range": "bytes */" + size}});
  }
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": res.headers.get("Content-Type") || "application/octet-stream",
      "Content-Length": String(end - start + 1),
      "Content-Range": "bytes " + start + "-" + end + "/" + size,
      "Accept-Ranges": "bytes"
    }
  });
}

async function mediaFetch(req){
  const c = await caches.open(MEDIA);
  const hit = await c.match(req.url);
  if(hit) return req.headers.has("range") ? rangeFromCache(req, hit) : hit;
  return fetch(req);   /* belum ada di cache: ambil dari jaringan (jangan simpan potongan Range) */
}

/* halaman: jaringan dulu (supaya pembaruan cepat sampai), jatuh ke cache bila lambat atau offline */
async function pageFetch(req){
  const c = await caches.open(CORE);
  try{
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(req, {signal: ctl.signal});
    clearTimeout(t);
    if(r && r.status === 200 && new URL(req.url).origin === self.location.origin){
      const u = new URL(req.url); u.search = ""; u.hash = "";
      c.put(u.href, r.clone());   /* satu salinan saja, apa pun parameter link-nya (?menu=, ?turnamen=, dst.) supaya cache tidak membengkak */
    }
    return r;
  }catch(err){
    return (await c.match(req, {ignoreSearch: true}))
      || (await c.match("index.html"))
      || (await c.match("./"))
      || Response.error();
  }
}

/* file lain di domain sendiri: pakai cache, perbarui diam-diam di belakang */
async function swr(req, cacheName, evt){
  const c = await caches.open(cacheName);
  const hit = await c.match(req);
  const net = fetch(req).then(r => { if(r && r.status === 200) c.put(req, r.clone()); return r; }).catch(() => null);
  if(evt) evt.waitUntil(net);
  return hit || (await net) || Response.error();
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if(req.method !== "GET") return;
  const url = new URL(req.url);

  /* SDK Firebase dari gstatic: disimpan supaya aplikasi tidak gagal memuat modul saat offline */
  if(url.origin === "https://www.gstatic.com" && url.pathname.startsWith("/firebasejs/")){
    e.respondWith(swr(req, SDK, e)); return;
  }
  if(url.origin !== self.location.origin) return;                 /* Firestore, API lain: biarkan lewat */
  if(url.pathname.indexOf("/.well-known/") !== -1) return;        /* assetlinks.json: jangan disimpan */
  if(url.pathname.endsWith("/sw.js")) return;
  /* permintaan jam server (?_st=...): selalu ke jaringan, jangan dijawab atau disimpan cache, supaya header Date-nya asli */
  if(url.searchParams.has("_st")) return;
  /* paket animasi Fitness (assets/fx/*.bin): sudah disimpan sendiri oleh menu Fitness (cache satutitik-fx-v6), jadi jangan disimpan dobel di sini */
  if(url.pathname.indexOf("/assets/fx/") !== -1) return;

  if(MENU_PATH.test(url.pathname) && req.mode !== "navigate"){
    if(self.location.origin !== "https://localhost") e.respondWith(menuFetch(e));   /* di dalam APK, berkas menu langsung dari aplikasi, tidak lewat cache */
    return;
  }
  if(url.pathname.indexOf("/media/") !== -1){ e.respondWith(mediaFetch(req)); return; }
  if(req.mode === "navigate" || req.destination === "document"){ e.respondWith(pageFetch(req)); return; }
  e.respondWith(swr(req, CORE, e));
});
