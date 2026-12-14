/* ==========================================================================
 * sw.js — Service Worker · Gestión de Territorios Vista Al Mar
 *
 * Estrategia:
 *  - Archivos propios (index.html, styles.css, supabase.js, app.js, icono.png):
 *    RED PRIMERO (siempre intenta traer la última versión) y, si no hay red o tarda
 *    demasiado, usa la copia guardada. Así la app abre sin conexión y las
 *    actualizaciones llegan en cuanto hay internet.
 *  - Librerías y fuentes de CDN (supabase-js, html2canvas, Google Fonts):
 *    CACHÉ PRIMERO + actualización en segundo plano (la app abre sin conexión).
 *  - Supabase (API, login, sincronización) y cualquier otro dominio: NO se intercepta.
 *
 * AL PUBLICAR CAMBIOS: sube VERSION (aquí) y el "?v=" de index.html al mismo valor.
 * Se activa solo (skipWaiting + claim) y también responde al mensaje 'SKIP_WAITING'
 * que envía el botón "Actualizar app" de la configuración.
 * ========================================================================== */

const VERSION = '2026.12.14';
const PREFIJO_CACHE = 'territorios-vdm-';
const CACHE = PREFIJO_CACHE + VERSION;

const BASE = new URL('./', self.location.href).href;          // carpeta donde está sw.js
const V = '?v=' + VERSION;
const INICIO = BASE + 'index.html';
const NUCLEO = ['index.html', 'styles.css' + V, 'supabase.js' + V, 'app.js' + V].map(p => BASE + p);
const OPCIONALES = [BASE + 'icono.png',
    'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
    'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js'];
// Solo estos archivos propios se interceptan
const RUTAS = ['', 'index.html', 'styles.css', 'supabase.js', 'app.js', 'icono.png'].map(p => new URL(BASE + p).pathname);
const HOSTS_CDN = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const ESPERA_RED_MS = 4000;                                     // si la red tarda más, se usa la copia guardada

// Los archivos se guardan con su "?v=" para no mezclar versiones. './' e index.html son la misma copia.
const claveDe = url => {
    const u = new URL(url), v = u.searchParams.get('v');
    const ruta = u.origin + u.pathname;
    return ruta === BASE || ruta === INICIO ? INICIO : ruta + (v ? '?v=' + v : '');
};

// La caché de esta versión solo admite su propio index.html y sus propios archivos
async function esDeEstaVersion(url, resp) {
    if (claveDe(url) === INICIO) return (await resp.clone().text()).includes('app.js' + V);
    const v = new URL(url).searchParams.get('v');
    return !v || v === VERSION;
}

/* ---------- Instalación: el núcleo completo o nada (si falla, sigue la versión anterior) ---------- */
self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        await Promise.all(NUCLEO.map(async url => {
            const resp = await fetch(new Request(url, { cache: 'reload' }));
            if (!resp.ok || !(await esDeEstaVersion(url, resp))) throw new Error('Publicación incompleta: ' + url);
            await cache.put(claveDe(url), resp);
        }));
        await Promise.allSettled(OPCIONALES.map(async url => {
            const resp = await fetch(new Request(url, { cache: 'reload' }));
            if (resp.ok) await cache.put(url.startsWith(BASE) ? claveDe(url) : url, resp);
        }));
        await self.skipWaiting();
    })());
});

/* ---------- Activación: limpia cachés antiguas de ESTA app y toma el control ---------- */
self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const nombres = await caches.keys();
        await Promise.all(nombres.filter(n => n.startsWith(PREFIJO_CACHE) && n !== CACHE).map(n => caches.delete(n)));
        await self.clients.claim();
    })());
});

self.addEventListener('message', event => {
    const d = event.data;
    if (d === 'SKIP_WAITING' || (d && d.type === 'SKIP_WAITING')) self.skipWaiting();
});

/* ---------- Peticiones ---------- */
self.addEventListener('fetch', event => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

    if (url.origin === self.location.origin) {
        if (!RUTAS.includes(url.pathname)) return;               // solo los archivos estáticos de la app
        event.respondWith(redPrimero(event, req));
    } else if (HOSTS_CDN.includes(url.hostname)) {
        event.respondWith(cachePrimeroYRefresca(event, req));
    }
    // Supabase y demás dominios: el navegador los gestiona directamente
});

async function redPrimero(event, req) {
    const cache = await caches.open(CACHE);
    const clave = claveDe(req.url);
    let guardado = Promise.resolve();
    // no-cache: revalida contra el servidor (evita servir archivos viejos de la caché HTTP del navegador)
    const red = fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then(resp => {
        if (resp.ok) {
            const copia = resp.clone();
            guardado = esDeEstaVersion(req.url, copia).then(si => si && cache.put(clave, copia)).catch(() => {});
        }
        return resp;
    });
    event.waitUntil(red.then(() => guardado).catch(() => {}));
    const limite = new Promise((_, rechazar) => setTimeout(() => rechazar(new Error('lento')), ESPERA_RED_MS));
    try {
        const resp = await Promise.race([red, limite]);
        if (resp.status >= 500) return (await cache.match(clave)) || resp;
        return resp;
    } catch (e) {
        return (await cache.match(clave)) || red;                 // sin copia: esperar a la red
    }
}

async function cachePrimeroYRefresca(event, req) {
    const cache = await caches.open(CACHE);
    const copia = await cache.match(req.url);
    const actualizar = fetch(new Request(req.url, { mode: 'cors', credentials: 'omit' }))
        .catch(() => fetch(req))
        .then(resp => { if (resp && (resp.ok || resp.type === 'opaque')) cache.put(req.url, resp.clone()); return resp; })
        .catch(() => null);
    if (copia) { event.waitUntil(actualizar); return copia; }
    return (await actualizar) || Response.error();
}
