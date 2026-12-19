/**
 * service-worker.js - Offline-first Service Worker for PrepOMR (Vercel cleanUrls compatible).
 */
const CACHE_NAME = "prepomr-cache-v2.4.0";
const OPENCV_URL = "https://docs.opencv.org/4.9.0/opencv.js";

const APP_SHELL = [
  "/",
  "/index.html",
  "/sheet",
  "/css/theme.css",
  "/css/app.css",
  "/js/app.js",
  "/js/layout.js",
  "/js/omr-core.js",
  "/js/storage.js",
  "/js/exam.js",
  "/js/scan.js",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/prepacademy-logo.png",
  "/icons/prepacademy-logo-dark.png",
  "/icons/prepacademy-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-192.png",
  "/icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.allSettled(
        APP_SHELL.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => {}),
        ),
      );
      try {
        const res = await fetch(OPENCV_URL, { mode: "cors" });
        if (res.ok) await cache.put(OPENCV_URL, res);
      } catch (e) {
        // Offline on first install — will cache on first scan
      }
      self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req, { ignoreSearch: true });

      if (cached) {
        // Stale-while-revalidate for same-origin assets
        if (req.url.startsWith(self.location.origin)) {
          fetch(req)
            .then((res) => {
              if (res && res.ok) cache.put(req, res.clone());
            })
            .catch(() => {});
        }
        return cached;
      }

      try {
        const res = await fetch(req);
        const isOpenCv = req.url === OPENCV_URL;
        const sameOrigin = req.url.startsWith(self.location.origin);
        if ((sameOrigin && res.ok) || (isOpenCv && (res.ok || res.type === "opaque"))) {
          cache.put(req, res.clone());
        }
        return res;
      } catch (e) {
        if (req.mode === "navigate") {
          const fallback =
            (await cache.match("/")) || (await cache.match("/index.html"));
          if (fallback) return fallback;
        }
        return Response.error();
      }
    })(),
  );
});
