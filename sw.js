// Versión reemplazada automáticamente por build.js en cada push (GitHub Actions)
const CACHE_NAME = 'vimeco-oc-v1798554667691';

const BASE = '/vimeco-oc';

const STATIC_ASSETS = [
  BASE + '/index.html',
  BASE + '/menu.html',
  BASE + '/perfil.html',
  BASE + '/compras.html',
  BASE + '/administracion.html',
  BASE + '/app.html',
  BASE + '/caja.html',
  BASE + '/css/styles.css',
  BASE + '/js/auth.js',
  BASE + '/js/app.js',
  BASE + '/js/firebase.js',
  BASE + '/js/drive.js',
  BASE + '/js/driveBackup.js',
  BASE + '/js/duplicados.js',
  BASE + '/js/gemini.js',
  BASE + '/js/ocCalc.js',
  BASE + '/js/perfil.js',
  BASE + '/js/ocGenerator.js',
  BASE + '/js/empresas.js',
  BASE + '/empresas.html',
  BASE + '/js/empresasConfig.js',
  BASE + '/js/fichaOC.js',
  BASE + '/js/fichaRemito.js',
  BASE + '/js/logoBase64.js',
  BASE + '/obras.html',
  BASE + '/js/obras.js',
  BASE + '/equipos.html',
  BASE + '/js/equipos.js',
  BASE + '/js/equiposComun.js',
  BASE + '/equipo.html',
  BASE + '/js/equipo.js',
  BASE + '/usuarios.html',
  BASE + '/js/usuarios.js',
  BASE + '/manifest.json',
  BASE + '/icono_app.png',
  BASE + '/icons/icon-192.png',
  BASE + '/icons/icon-512.png',
  BASE + '/icons/badge-vimeco.png',
  BASE + '/js/jspdf.umd.min.js',
  BASE + '/historial.html',
  BASE + '/proveedores.html',
  BASE + '/js/proveedores.js',
  BASE + '/cotizaciones.html',
  BASE + '/js/cotizaciones.js',
  BASE + '/js/cotizacionCalc.js',
  BASE + '/js/barraLetras.js',
  BASE + '/js/historial.js',
  BASE + '/js/driveQueue.js',
  BASE + '/facturas.html',
  BASE + '/js/facturas.js',
  BASE + '/remitos.html',
  BASE + '/js/remitos.js',
  BASE + '/js/buscarOC.js',
  BASE + '/js/borradorArchivo.js',
  BASE + '/js/entregas.js',
  BASE + '/js/entregasPDF.js',
  BASE + '/js/cotizacionPDF.js',
  BASE + '/js/icons.js',
  BASE + '/js/install.js',
  BASE + '/js/ui.js',
  BASE + '/js/montoCalc.js',
  BASE + '/js/caja.js',
  BASE + '/js/cajaPDF.js',
  BASE + '/js/scanner.js',
  BASE + '/js/fichaArchivo.js',
  BASE + '/actividad.html',
  BASE + '/js/actividad.js',
  BASE + '/js/novedadesDatos.js',
  BASE + '/personal-config.html',
  BASE + '/js/personal-config.js',
  BASE + '/personal.html',
  BASE + '/js/personal.js',
  BASE + '/personal-obra.html',
  BASE + '/js/personal-obra.js',
  BASE + '/autorizaciones.html',
  BASE + '/js/autorizaciones.js',
  BASE + '/reportes.html',
  BASE + '/archivo.html',
  BASE + '/js/archivo.js',
  BASE + '/assets/fonts/geist.woff2',
  BASE + '/assets/fonts/plus-jakarta-sans.woff2',
  BASE + '/js/reportes.js',
  BASE + '/js/reportesObras.js',
  BASE + '/js/reportesPrecios.js',
  BASE + '/js/vocabulario.js',
  BASE + '/js/reportesResumen.js',
  BASE + '/js/reportesDetalle.js',
  BASE + '/js/presupuesto.js',
  BASE + '/js/resumenPDF.js',
  BASE + '/js/dolar.js',
  BASE + '/js/push.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.all(
        STATIC_ASSETS.map(url => cache.add(url).catch(() => {}))
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME && k !== 'share-target').map(k => caches.delete(k))))
      .then(() => self.clients.claim())
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then(clients => clients.forEach(c => c.postMessage({ type: 'SW_UPDATED' })))
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Web Share Target: guarda el archivo en cache y redirige a app.html
  if (event.request.method === 'POST' &&
      (url.pathname === BASE + '/app.html' || url.pathname === BASE + '/facturas.html')) {
    event.respondWith((async () => {
      // Pase lo que pase se redirige a app.html: si algo falla acá (multipart
      // mal formado, caché llena) la app muestra igual el cartel de "no llegó
      // el archivo". Sin el redirect quedaba una pantalla de error de Chrome.
      try { await guardarCompartido(event.request); }
      catch (e) { console.warn('share-target:', e); }
      return Response.redirect(BASE + '/app.html?compartido=1', 303);
    })());
    return;
  }

  // Network-only: Google APIs (Drive, OAuth, Gemini) y Firebase.
  // No se llama a event.respondWith(): así el navegador maneja la request
  // nativamente sin pasar por el SW. Re-hacer fetch(event.request) acá
  // rompe en iOS/Safari con bodies binarios (multipart de subida a Drive),
  // tirando "TypeError: Load failed".
  if (url.hostname.endsWith('.googleapis.com') ||
      url.hostname.endsWith('.firebaseio.com')) {
    return;
  }

  // dolarapi.com: cotización del dólar. Debe ser siempre fresca — si el SW la
  // cacheara (cache-first de terceros, más abajo) devolvería siempre el primer
  // valor. Se deja pasar a la red nativamente (y dolar.js cachea en localStorage).
  // Lo mismo con los feriados nacionales (argentinadatos.com, Personal → configuración):
  // un traslado por decreto tiene que llegar, no quedar la primera lista cacheada.
  if (url.hostname.endsWith('dolarapi.com') || url.hostname.endsWith('argentinadatos.com')) {
    return;
  }

  // Solo interceptamos GET; el resto lo maneja el navegador nativamente.
  if (event.request.method !== 'GET') return;

  const sameOrigin = url.origin === self.location.origin;
  const path       = url.pathname;

  // Assets pesados/inmutables → cache-first (no re-descargar en cada carga):
  // librerías vendorizadas (opencv, jscanify), jsPDF, imágenes y fuentes.
  const heavy = /\/js\/vendor\//.test(path)
             || /jspdf\.umd\.min\.js$/.test(path)
             || /\.(png|jpg|jpeg|gif|svg|ico|woff2?|ttf)$/i.test(path);

  // Código de la app (HTML, JS, CSS, JSON) y navegaciones → network-first:
  // siempre trae lo último cuando hay red, y cae a la caché si estás offline.
  // Esto garantiza que la versión deployada se refleje sin depender de que
  // el SW nuevo se active (causa de que en desktop quedara pegada la versión vieja).
  const appCode = sameOrigin && !heavy &&
    (event.request.mode === 'navigate' || /\.(html|js|css|json)$/i.test(path));

  if (appCode) {
    // no-store: se saltea la caché HTTP del navegador (GitHub Pages sirve
    // max-age=600) y siempre revalida contra la red, así el deploy nuevo se ve
    // enseguida. Offline: cae a la caché del SW por el catch.
    event.respondWith(
      fetch(event.request, { cache: 'no-store' })
        .then(response => {
          if (response && response.status === 200 && response.type !== 'opaque') {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request, { ignoreSearch: true }))
    );
    return;
  }

  // Resto (assets pesados, terceros cacheables) → cache-first
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(response => {
        if (!response || response.status !== 200 || response.type === 'opaque') return response;
        const clone = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        return response;
      });
    })
  );
});

// Notificaciones push (js/push.js + apps-script/notificaciones.gs). Llegan como
// mensajes de datos de FCM y se dibujan acá: sin el SDK de Firebase en el SW
// nadie más las muestra, y iOS da de baja la suscripción si un push no muestra nada.
self.addEventListener('push', event => {
  let d = {};
  try {
    const j = event.data ? event.data.json() : {};
    d = { ...(j.notification || {}), ...(j.data || {}) };
  } catch (_) {}
  const opts = {
    body: d.body || '',
    icon: BASE + '/icons/icon-192.png',
    // Ícono chico de la barra de estado (Android): silueta blanca, se usa sólo el alfa.
    badge: BASE + '/icons/badge-vimeco.png',
    data: { url: d.url || 'autorizaciones.html' }
  };
  if (d.tag) { opts.tag = d.tag; opts.renotify = true; }
  event.waitUntil(self.registration.showNotification(d.title || 'VIMECO OC', opts));
});

// Al tocarla: si ya hay una ventana en Autorizaciones se la lleva a la pestaña
// pedida; si no, se abre una nueva. No se reusa cualquier ventana de la app
// porque podría tener una OC a medio cargar.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || 'autorizaciones.html',
                      self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => new URL(c.url).pathname === BASE + '/autorizaciones.html');
    if (w) {
      try { await w.focus(); await w.navigate(url); return; } catch (_) {}
    }
    await self.clients.openWindow(url);
  })());
});

// Web Share Target: deja en la caché 'share-target' el archivo compartido o,
// si no vino, 'shared-info' con el nombre que mandó la app de origen.
async function guardarCompartido(request) {
  const cache = await caches.open('share-target');
  await cache.delete('shared-info');
  // Sin archivo (o si el envío no se puede leer), uno que haya quedado de un
  // envío anterior no es este.
  await cache.put('shared-info', new Response(JSON.stringify({ nombre: '' })));
  await cache.delete('shared-file');
  const formData = await request.formData();
  // Se toma el primer archivo con contenido, venga en el campo que venga:
  // algunas apps no respetan el nombre 'file' del manifest.
  let file = null;
  const textos = [];
  for (const [, v] of formData.entries()) {
    if (typeof v === 'string') { if (v.trim()) textos.push(v.trim()); continue; }
    if (!file && v.size > 0) file = v;
  }
  if (file) {
    // Algunas apps declaran el PDF con un tipo genérico: el tipo real se
    // saca de los primeros bytes (y el nombre se completa con su extensión).
    const { type, ext } = await tipoReal(file);
    let name = file.name || 'compartido';
    if (ext && !/\.[a-z0-9]{2,4}$/i.test(name)) name += ext;
    await cache.put('shared-file', new Response(file, {
      headers: { 'X-File-Name': name, 'Content-Type': type }
    }));
    await cache.delete('shared-info');
  } else {
    // Chrome 153 descarta el archivo pero entrega título y texto; algunas
    // apps (Files de Google) mandan ahí el nombre del archivo. Se guarda
    // para decirle al usuario qué buscar al elegirlo a mano.
    const nombre = textos.find(t => !/\n/.test(t) && t.length <= 150 && /\.[a-z0-9]{2,5}$/i.test(t)) || '';
    await cache.put('shared-info', new Response(JSON.stringify({ nombre })));
  }
}

// Tipo real de un archivo por su firma (magic bytes). Si no se reconoce, se
// deja el tipo declarado.
async function tipoReal(file) {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const txt = String.fromCharCode(...b);
  if (txt.startsWith('%PDF'))                               return { type: 'application/pdf', ext: '.pdf' };
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF)       return { type: 'image/jpeg', ext: '.jpg' };
  if (b[0] === 0x89 && txt.slice(1, 4) === 'PNG')            return { type: 'image/png', ext: '.png' };
  if (txt.startsWith('RIFF') && txt.slice(8, 12) === 'WEBP') return { type: 'image/webp', ext: '.webp' };
  return { type: file.type || 'application/octet-stream', ext: '' };
}
