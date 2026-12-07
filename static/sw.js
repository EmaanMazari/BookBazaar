/* ========================================================
   Bookzy AI — Progressive Web App (PWA) Service Worker
   Optimized for Android Mobile App (APK / TWA / PWABuilder)
   Caching static shell assets without breaking real-time APIs
======================================================== */

const CACHE_NAME = 'bookzy-pwa-v2';

// Static App Shell assets to cache for offline resilience and fast loads
const STATIC_SHELL_ASSETS = [
    '/',
    '/static/css/app.css',
    '/static/js/app.js',
    '/static/js/app.js?v=20261207',
    '/static/manifest.json',
    '/static/img/icons/icon-192x192.png',
    '/static/img/icons/icon-512x512.png',
    '/static/img/icons/icon-maskable-192x192.png',
    '/static/img/icons/icon-maskable-512x512.png'
];

// Install Event: Pre-cache static app shell
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(STATIC_SHELL_ASSETS).catch((err) => {
                console.warn('[Bookzy SW] Some static assets failed to pre-cache:', err);
            });
        }).then(() => self.skipWaiting())
    );
});

// Activate Event: Clean up outdated caches and claim clients immediately
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) => {
            return Promise.all(
                cacheNames
                    .filter((name) => name !== CACHE_NAME)
                    .map((name) => {
                        console.log('[Bookzy SW] Removing outdated cache:', name);
                        return caches.delete(name);
                    })
            );
        }).then(() => self.clients.claim())
    );
});

// Fetch Event: Network-first for dynamic APIs / HTML, Cache-first for static assets
self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    // 1. Never intercept or cache non-GET requests (POST, PUT, DELETE)
    if (request.method !== 'GET') {
        return;
    }

    // 2. Never cache dynamic backend APIs or administrative endpoints
    const isApiRequest = url.pathname.startsWith('/api/');
    const isAdminRequest = url.pathname.startsWith('/admin-panel/') || url.pathname.startsWith('/django-admin/');
    const isMediaRequest = url.pathname.startsWith('/media/');

    if (isApiRequest || isAdminRequest || isMediaRequest) {
        // Direct network fetch with zero offline caching to ensure real-time accuracy
        return;
    }

    // 3. Static Shell Assets: Network-first for JS/CSS (prevents stale scanner/UI), Cache-first for icons/images
    if (url.pathname.startsWith('/static/')) {
        const isCodeAsset = url.pathname.endsWith('.js') || url.pathname.endsWith('.css');
        if (isCodeAsset) {
            event.respondWith(
                fetch(request).then((networkResponse) => {
                    if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
                        const responseToCache = networkResponse.clone();
                        caches.open(CACHE_NAME).then((cache) => {
                            cache.put(request, responseToCache);
                        });
                    }
                    return networkResponse;
                }).catch(() => {
                    return caches.match(request).then((cachedResponse) => {
                        return cachedResponse || new Response('', { status: 408, statusText: 'Asset Offline' });
                    });
                })
            );
            return;
        }
        event.respondWith(
            caches.match(request).then((cachedResponse) => {
                if (cachedResponse) {
                    return cachedResponse;
                }
                return fetch(request).then((networkResponse) => {
                    if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
                        const responseToCache = networkResponse.clone();
                        caches.open(CACHE_NAME).then((cache) => {
                            cache.put(request, responseToCache);
                        });
                    }
                    return networkResponse;
                }).catch(() => {
                    // Return empty response if offline and not in cache
                    return new Response('', { status: 408, statusText: 'Asset Offline' });
                });
            })
        );
        return;
    }

    // 4. HTML Page Navigation: Network-first with cache fallback
    if (request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html')) {
        event.respondWith(
            fetch(request).then((networkResponse) => {
                if (networkResponse && networkResponse.status === 200) {
                    const responseToCache = networkResponse.clone();
                    caches.open(CACHE_NAME).then((cache) => {
                        cache.put(request, responseToCache);
                    });
                }
                return networkResponse;
            }).catch(() => {
                // If offline, serve the pre-cached homepage shell
                return caches.match('/').then((cachedShell) => {
                    return cachedShell || new Response('<h1>Bookzy AI</h1><p>You are currently offline. Please reconnect to internet.</p>', {
                        headers: { 'Content-Type': 'text/html' }
                    });
                });
            })
        );
        return;
    }

    // 5. Default: Network with cache fallback
    event.respondWith(
        fetch(request).catch(() => caches.match(request))
    );
});
