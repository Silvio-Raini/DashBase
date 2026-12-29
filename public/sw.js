// Retires the former app service worker. Browsers that still run it fetch
// this file on their update check; a missing file would leave the old worker
// serving its cached shell. This worker handles no fetches.
self.addEventListener("install", () => {
    self.skipWaiting();
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        (async () => {
            const names = await caches.keys().catch(() => []);
            await Promise.all(names.map((name) => caches.delete(name).catch(() => false)));
            await self.clients.claim();
            const windows = await self.clients.matchAll({ type: "window" });
            await self.registration.unregister();
            // Open windows still show the old shell. Navigating is not awaited:
            // the navigation waits for this activation to finish.
            for (const client of windows) client.navigate(client.url).catch(() => {});
        })(),
    );
});
