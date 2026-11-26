/* Hattingh Golf Inventory — app-shell cache. Photos live in IndexedDB, not here. */
const CACHE = "hg-inventory-v1";
const SHELL = [
  "./",
  "./index.html",
  "./css/app.css",
  "./js/db.js",
  "./js/photos.js",
  "./js/app.js",
  "./manifest.json",
  "./favicon.svg",
  "./images/logo.svg",
  "./images/logo-192.png",
  "./images/logo-512.png",
  "./images/apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const fetched = fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === "basic") {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      // Network first for HTML so updates show up; cache first for the rest.
      if (req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html")) {
        return fetched.then((res) => res || cached || caches.match("./index.html"));
      }
      return cached || fetched;
    })
  );
});
