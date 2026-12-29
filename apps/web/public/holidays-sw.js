// Tripcod holidays: offline copies of booking pages and travel documents.
// Scope: /holidays/ only. Network first; the cache is only a fallback when offline.
// Never caches API writes, payments or checkout.
const CACHE = "tripcod-holidays-v1";
const API_ORIGINS = ["https://api.tripcod.com"];

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("tripcod-holidays-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

function cacheable(request) {
  if (request.method !== "GET") return false;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    // Booking pages, their documents, and the static assets they need.
    return url.pathname.startsWith("/holidays/booking/") || url.pathname.startsWith("/_next/static/");
  }
  // Booking data read by the booking page (GET only; never payments).
  return API_ORIGINS.includes(url.origin) && /^\/api\/packages\/bookings\/[^/]+$/.test(url.pathname);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!cacheable(request)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(request);
      if (res.ok && res.type !== "opaqueredirect") await cache.put(request, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(request);
      if (hit) return hit;
      throw err;
    }
  })());
});
