const CACHE = "berry-creek-dh-game-v9-28-0";
const ASSETS = ["./", "./index.html", "./styles.css?v=9.28.0", "./score-engine.js", "./round-state.js?v=9.28.0", "./leaderboard-sort.js", "./scorecard-export.js", "./live-round-sync.js?v=9.28.0", "./score-input.js?v=9.28.0", "./app.js?v=9.28.0", "./manifest.webmanifest", "./version.json", "./app-icon-master.png?v=9.28.0", "./berry-creek-leader-flower.png", "./eagle-call.wav", "./app-icon-32.png?v=9.28.0", "./app-icon-180.png?v=9.28.0", "./app-icon-192.png?v=9.28.0", "./app-icon-512.png?v=9.28.0"];
self.addEventListener("install", (event) => event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS))));
self.addEventListener("activate", (event) => event.waitUntil(Promise.all([caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))), self.clients.claim()])));
self.addEventListener("message", (event) => { if (event.data?.type === "SKIP_WAITING") self.skipWaiting(); });
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  const networkFirst = event.request.mode === "navigate" || /\.(?:js|css|html|json)$/.test(url.pathname);
  if (networkFirst) {
    event.respondWith(fetch(event.request).then((response) => { const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(event.request, copy)); return response; }).catch(() => caches.match(event.request)));
  } else {
    event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => { const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(event.request, copy)); return response; })));
  }
});
