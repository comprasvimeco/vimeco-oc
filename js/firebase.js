/* global FIREBASE_CONFIG */
/* Firebase RTDB — REST API con optimistic locking (sin SDK) */

/* Las escrituras que la pantalla espera llevan tope de tiempo: un fetch sin
   AbortController puede quedar pendiente para siempre (la pestaña suspendida al
   bloquear el celular, la red caída sin cerrar el socket) y dejar un botón
   girando sin error ni resultado. Con el tope, el cuelgue se vuelve un error que
   quien llama ya sabe mostrar. Las lecturas de fondo siguen sin tope: si tardan,
   no hay nadie esperándolas. */
window._fetchConTope = function (url, opts, ms = 20000) {
  const ctrl = new AbortController();
  const to   = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...(opts || {}), signal: ctrl.signal })
    .catch(err => {
      if (err && err.name === 'AbortError') throw new Error(`Sin respuesta tras ${Math.round(ms / 1000)}s`);
      throw err;
    })
    .finally(() => clearTimeout(to));
};

(function () {
  const _SEED = 2059; // first claim → 2060

  function _url() {
    return FIREBASE_CONFIG.databaseURL + '/oc_counter.json';
  }

  const _COUNTER_KEY = 'vimeco_oc_counter';

  window.readNextOCSeq = async function () {
    try {
      const resp = await fetch(_url());
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const val     = await resp.json();
      const current = val ?? _SEED;
      try { localStorage.setItem(_COUNTER_KEY, String(current)); } catch (_) {}
      return current + 1;
    } catch (_) {
      const cached = parseInt(localStorage.getItem(_COUNTER_KEY) || '0', 10);
      return (cached || _SEED) + 1;
    }
  };

  // Incremento atómico via ETag (optimistic locking); fallback local si no hay red
  window.claimNextOCSeq = async function () {
    for (let i = 0; i < 5; i++) {
      let getResp;
      try { getResp = await fetch(_url(), { headers: { 'X-Firebase-ETag': 'true' } }); }
      catch (_) { break; }  // sin red → salir del loop y usar fallback local
      if (!getResp.ok) throw new Error('HTTP ' + getResp.status);
      const etag    = getResp.headers.get('ETag');
      const current = await getResp.json();
      const next    = (current ?? _SEED) + 1;

      let putResp;
      try {
        putResp = await fetch(_url(), {
          method:  'PUT',
          headers: { 'Content-Type': 'application/json', 'if-match': etag },
          body:    String(next)
        });
      } catch (_) { break; }
      if (putResp.status === 200) {
        try { localStorage.setItem(_COUNTER_KEY, String(next)); } catch (_) {}
        return next;
      }
      // 412 = otro usuario actualizó el contador primero → reintento
    }

    // Fallback offline: usar contador cacheado si existe, sino timestamp como secuencia única
    const cached = parseInt(localStorage.getItem(_COUNTER_KEY) || '0', 10);
    const next   = cached ? cached + 1 : Math.floor(Date.now() / 1000);
    try { localStorage.setItem(_COUNTER_KEY, String(next)); } catch (_) {}
    return next;
  };

  window.setOCSeqTo = async function (targetSeq) {
    const resp = await fetch(_url(), {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    String(targetSeq - 1)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };
})();

// ─── Historial de OC ────────────────────────────────
(function () {
  const _base = () => FIREBASE_CONFIG.databaseURL;

  function _proveedorKey(p) {
    const cuit = (p.cuit || '').replace(/[-\s]/g, '');
    if (cuit.length >= 10) return 'cuit_' + cuit;
    return 'nom_' + (p.nombre || '').toLowerCase().replace(/[^a-z0-9]/g, '_').substring(0, 40);
  }

  // `extra` permite adjuntar campos adicionales al registro (estado, autorizacion,
  // _payload para regenerar el PDF, etc.) sin duplicar la construcción del record.
  window.saveOCToHistory = async function (ocData, total, extra = {}) {
    const key  = ocData.nroOC.replace(/-/g, '');
    const prov = ocData.proveedor;
    const clean = v => (v && v !== '—') ? v : '';

    const record = {
      nroOC:      ocData.nroOC,
      fecha:      ocData.fecha,
      // Con fecha de emisión elegida a mano, `timestamp` es esa fecha (Reportes cuenta
      // la OC en su mes) y `creadaEn` cuándo se cargó de verdad.
      timestamp:  ocData._timestamp || Date.now(),
      ...(ocData._timestamp ? { fechaManual: true, creadaEn: Date.now() } : {}),
      responsable: {
        codigo: sessionStorage.getItem('responsable_code') || '',
        nombre: ocData.ejecutor || ''
      },
      proveedor: {
        nombre:      prov.nombre,
        cuit:        clean(prov.cuit),
        codigoInterno: clean(prov.codigoInterno),
        domicilio:   clean(prov.domicilio),
        telefonos:   clean(prov.telefonos),
        condicionIVA: clean(prov.iva),
        ref:         clean(prov.ref)
      },
      obra:           prov.ubicacion,
      // Sólo las OC de otra empresa (js/empresas.js): las de VIMECO quedan como siempre.
      ...(ocData.empresa && ocData.empresa.id !== 'vimeco' ? { empresa: { id: ocData.empresa.id, nombre: ocData.empresa.nombre } } : {}),
      rubro:          ocData.rubro  || null,
      equipo:         ocData.equipo || null,
      moneda:         ocData.moneda || 'ARS',
      condicionPago:  clean(prov.pago),
      items:          ocData.items,
      impuestos:      ocData.impuestos,
      total:          total,
      descuento:      ocData._descuento      || { pct: null, monto: 0 },
      noGravado:      ocData._noGravado      || { pct: null, monto: 0 },
      impuestosExtra: ocData._impuestosExtra || [],
      // Snapshot de la cotización del dólar al momento de emitir la OC.
      // Permite reexpresar el total en ARS/USD con el valor real de esa fecha.
      // null si nunca se pudo traer (offline sin caché previa).
      // `usada`: la que tomó la OC (del presupuesto, el oficial promedio o a mano).
      cotizacion:     (() => {
        const snap = typeof getDolarCached === 'function' ? getDolarCached() : null;
        const u = ocData.moneda === 'USD' && ocData.cotizacionUsada;
        return u ? { ...(snap || {}), usada: u.valor, origen: u.origen } : snap;
      })(),
      ...extra
    };

    const base = _base();
    const resp = await fetch(`${base}/historial/${key}.json`, {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(record)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);

    // Actualizar índice de proveedores (no bloquea si falla)
    const provKey = _proveedorKey(record.proveedor);
    fetch(`${base}/proveedores/${provKey}.json`, {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(record.proveedor)
    }).catch(() => {});
  };

  // Borra una entrada del índice de proveedores vistos (se rearma solo con la
  // próxima OC). Se usa al migrar la key por cambio de CUIT para no dejar la copia
  // vieja resurgiendo como sugerencia duplicada.
  window.deleteProveedorSeen = async function (key) {
    const resp = await fetch(_base() + '/proveedores/' + key + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.getProveedores = async function () {
    const resp = await fetch(_base() + '/proveedores.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.values(data).filter(p => p && p.nombre);
  };

  // Base maestra de proveedores (importada del ERP). Editable desde la app con
  // confirmación (ver saveProveedorToBase en app.js).
  // Preserva la key del nodo en `_key`: es la identidad canónica del proveedor
  // (siempre `cuit_<dígitos>`), aun si el campo `cuit` interno quedó desalineado
  // por una edición manual en la consola.
  // Defensiva: si el nodo no existe o no hay permiso, devuelve [] y la app sigue igual.
  window.getProveedoresBase = async function () {
    try {
      const resp = await fetch(_base() + '/proveedores_base.json');
      if (!resp.ok) return [];
      const data = await resp.json();
      if (!data) return [];
      return Object.entries(data)
        .filter(([, p]) => p && p.nombre)
        .map(([k, p]) => ({ ...p, _key: k }));
    } catch (_) { return []; }
  };

  // Escribe (crea o pisa) un proveedor en la base maestra bajo la key dada.
  window.saveProveedorBase = async function (key, obj) {
    const resp = await fetch(_base() + '/proveedores_base/' + key + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(obj)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Borra un nodo de la base maestra (se usa al migrar la key por cambio de CUIT).
  window.deleteProveedorBase = async function (key) {
    const resp = await fetch(_base() + '/proveedores_base/' + key + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Busca un proveedor en la base por CUIT (normalizado a dígitos). null si no está.
  window.getProveedorBaseByCuit = async function (cuit) {
    const dig = (cuit || '').replace(/\D/g, '');
    if (dig.length < 10) return null;
    try {
      const resp = await fetch(_base() + '/proveedores_base/cuit_' + dig + '.json');
      if (!resp.ok) return null;
      return await resp.json();
    } catch (_) { return null; }
  };

  window.getFirma = async function (codigo) {
    const resp = await fetch(_base() + '/firmas/' + codigo + '.json');
    if (!resp.ok) return null;
    return await resp.json(); // base64 string o null
  };

  window.saveFirma = async function (codigo, base64) {
    const resp = await _fetchConTope(_base() + '/firmas/' + codigo + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(base64)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Con `conAutorizaciones`, además de las propias entran las OC en las que el
  // usuario participó de la autorización: las que pidió, las que le pidieron y
  // las que firmó (Historial).
  //
  // Con `obrasJefe` (el Set de alcanceOC) entran también todas las OC de las
  // obras que el usuario tiene a cargo como Jefe de Obra.
  window.getHistorial = async function (codigoResponsable, isAdmin = false, conAutorizaciones = false, obrasJefe = null) {
    const resp = await fetch(_base() + '/historial.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    let ocs = Object.values(data).filter(oc => oc && oc.nroOC);
    // El super-admin (0000) y los usuarios con permiso admin ven todas las OC.
    if (codigoResponsable !== '0000' && !isAdmin) {
      const participo = oc => {
        const a = oc.autorizacion;
        return !!a && (a.solicitadoPor?.codigo === codigoResponsable ||
                       a.solicitadoA?.codigo   === codigoResponsable ||
                       a.firmaCodigo           === codigoResponsable);
      };
      ocs = ocs.filter(oc => oc.responsable?.codigo === codigoResponsable ||
                             (conAutorizaciones && participo(oc)) ||
                             esDeObrasJefe(oc, obrasJefe));
    }
    const sorted = ocs.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    try { localStorage.setItem(`vimeco_hist_${codigoResponsable}`, JSON.stringify(sorted.slice(0, 5))); } catch (_) {}
    return sorted;
  };

  window.getHistorialCached = function (codigoResponsable) {
    try {
      const raw = localStorage.getItem(`vimeco_hist_${codigoResponsable}`);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  };

  // ─── Autorizaciones ───────────────────────────────
  // Para elegir autorizador se usa getUsuariosActivos(): cualquier usuario
  // activo puede autorizar (si no tiene firma, la dibuja en el momento).

  // El historial completo se pide una sola vez para las tres bandejas de esta
  // pantalla (pendientes / mis pedidos / resueltas por mí).
  let _histCache = null;
  async function _historialEntries() {
    if (_histCache) return _histCache;
    _histCache = (async () => {
      const resp = await fetch(_base() + '/historial.json');
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      if (!data) return [];
      return Object.entries(data).map(([key, oc]) => ({ _key: key, ...oc })).filter(Boolean);
    })();
    _histCache.catch(() => { _histCache = null; });
    setTimeout(() => { _histCache = null; }, 10000);
    return _histCache;
  }

  // Las bandejas sólo necesitan las OC donde el usuario participa (pocas), no el
  // historial entero (~600 KB). Con los índices de las reglas de la base
  //   "historial": { ".indexOn": ["autorizacion/solicitadoA/codigo",
  //                               "autorizacion/solicitadoPor/codigo",
  //                               "autorizacion/firmaCodigo"] }
  // se piden filtradas por el servidor. Si el índice falta, Firebase responde 400
  // y se cae al historial completo, como antes.
  let _sinIndice = false;
  const _porCampoCache = {};
  function _historialPor(campo, codigo) {
    if (_sinIndice) return _historialEntries();
    const id = campo + '=' + codigo;
    if (_porCampoCache[id]) return _porCampoCache[id];
    const p = (async () => {
      const q = '?orderBy=' + encodeURIComponent(JSON.stringify(campo)) +
                '&equalTo=' + encodeURIComponent(JSON.stringify(String(codigo)));
      const resp = await fetch(_base() + '/historial.json' + q);
      if (resp.status === 400) { _sinIndice = true; return _historialEntries(); }
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      return Object.entries(data || {}).map(([key, oc]) => ({ _key: key, ...oc })).filter(Boolean);
    })();
    _porCampoCache[id] = p;
    p.catch(() => { delete _porCampoCache[id]; });
    setTimeout(() => { delete _porCampoCache[id]; }, 10000);
    return p;
  }

  // OC en estado 'pendiente' cuya autorización fue solicitada al usuario dado.
  window.getAutorizacionesPendientes = async function (codigo) {
    return (await _historialPor('autorizacion/solicitadoA/codigo', codigo))
      .filter(oc => oc && oc.estado === 'pendiente' &&
                    oc.autorizacion && oc.autorizacion.solicitadoA &&
                    oc.autorizacion.solicitadoA.codigo === codigo)
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  };

  // Espejo de la anterior, del lado del solicitante: OC cuya autorización pedí YO
  // (cualquier estado: pendiente / autorizada / rechazada), para ver en qué quedó.
  window.getMisSolicitudes = async function (codigo) {
    return (await _historialPor('autorizacion/solicitadoPor/codigo', codigo))
      .filter(oc => oc && oc.autorizacion && oc.autorizacion.solicitadoPor &&
                    oc.autorizacion.solicitadoPor.codigo === codigo)
      .sort((a, b) => (b.autorizacion.solicitadoEn || b.timestamp || 0) -
                      (a.autorizacion.solicitadoEn || a.timestamp || 0));
  };

  // OC que este usuario ya resolvió: las que firmó (estado 'autorizada') y las
  // que rechazó. El rechazo no guarda quién lo hizo, así que también se toman
  // las que le fueron dirigidas (solicitadoA).
  window.getAutorizacionesResueltas = async function (codigo) {
    const [dirigidas, firmadas] = await Promise.all([
      _historialPor('autorizacion/solicitadoA/codigo', codigo),
      _historialPor('autorizacion/firmaCodigo', codigo)
    ]);
    const vistas = new Set();
    return [...dirigidas, ...firmadas]
      .filter(oc => {
        if (!oc || !oc.autorizacion || vistas.has(oc._key)) return false;
        vistas.add(oc._key);
        if (oc.estado !== 'autorizada' && oc.estado !== 'rechazada') return false;
        const a = oc.autorizacion;
        return a.firmaCodigo === codigo || (a.solicitadoA && a.solicitadoA.codigo === codigo);
      })
      .sort((a, b) => (b.autorizacion.resueltoEn || b.timestamp || 0) -
                      (a.autorizacion.resueltoEn || a.timestamp || 0));
  };
})();

// ─── Gestión de Obras ───────────────────────────────
(function () {
  const _base = () => FIREBASE_CONFIG.databaseURL;

  // Rubros de una obra: del objeto crudo `/obras/{k}/rubros` a una lista
  // ordenada [{ id, nombre, orden }]. Un rubro borrado desaparece de acá pero
  // sigue nombrado en las OC que ya lo usaron (guardan el nombre, no sólo el id).
  window.rubrosList = function (rubros) {
    if (!rubros) return [];
    return Object.entries(rubros)
      .filter(([, r]) => r && r.nombre)
      .map(([id, r]) => ({ id, nombre: r.nombre, orden: r.orden ?? 0 }))
      .sort((a, b) => (a.orden - b.orden) || a.nombre.localeCompare(b.nombre));
  };

  window.getObrasActivas = async function () {
    const resp = await fetch(_base() + '/obras.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .filter(([, o]) => o && o.nombre && o.activa)
      .map(([key, o]) => ({
        key,
        nombre:         o.nombre,
        lugar_entrega:  o.lugar_entrega || '',
        categoria:      o.categoria || null,
        rubros:         window.rubrosList(o.rubros),
        rubrosCerrados: !!o.rubrosCerrados
      }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  };

  window.getAllObras = async function () {
    const resp = await fetch(_base() + '/obras.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .filter(([, o]) => o && o.nombre)
      .map(([key, o]) => ({ key, ...o }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  };

  window.saveObra = async function (key, data) {
    const resp = await fetch(_base() + '/obras/' + key + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(data)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.patchObra = async function (key, fields) {
    const resp = await fetch(_base() + '/obras/' + key + '.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.patchHistorialEntry = async function (key, fields) {
    const resp = await _fetchConTope(_base() + '/historial/' + key + '.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Estado actual de una OC leído del servidor (no del caché). Lo usan firmar,
  // rechazar y cancelar un pedido para no pisar lo que resolvió el otro lado.
  window.getHistorialEstado = async function (key) {
    const resp = await _fetchConTope(_base() + '/historial/' + key + '/estado.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return await resp.json();
  };

  // A quién está pedida hoy la autorización (el solicitante puede cambiarlo).
  window.getHistorialAutorizador = async function (key) {
    const resp = await _fetchConTope(_base() + '/historial/' + key + '/autorizacion/solicitadoA/codigo.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return await resp.json();
  };

  // Link al presupuesto de una OC pendiente, leído del servidor: la bandeja se
  // carga una vez y la subida puede haber llegado después.
  window.getHistorialFuente = async function (key) {
    const resp = await _fetchConTope(_base() + '/historial/' + key + '/fuenteUrl.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return (await resp.json()) || '';
  };

  // Borra un registro del historial (corrección de datos, solo admin).
  window.deleteHistorialEntry = async function (key) {
    const resp = await fetch(_base() + '/historial/' + key + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // ─── Adjuntos de una OC ───────────────────────────
  // `/historial/{key}/adjuntos` es la huella de qué archivos se le cargaron a la
  // OC. Existe para poder mostrar "esta OC ya tiene factura" en la lista sin
  // pedirle nada a Drive: el historial ya viene entero en getHistorial().
  // registro = { tipo:'factura'|'otro'|'desconocido', nombre, ts, por }

  // Qué se le cargó ya a esta OC, leyendo ese mismo nodo:
  //   'con'    → hay al menos un archivo cargado como factura
  //   'otros'  → hay archivos, pero ninguno rotulado factura. Son las cargas
  //              previas a v166, cuando la pantalla no distinguía qué se subía:
  //              no se puede afirmar ni que tiene ni que le falta.
  //   'sin'    → no hay ningún archivo registrado
  // Vive acá —y no en facturas.js— porque lo leen dos pantallas (Facturas y el
  // resumen de Reportes) y el criterio tiene que ser uno solo.
  window.estadoFacturaOC = function (oc) {
    const lista = Object.values((oc && oc.adjuntos) || {}).filter(Boolean);
    const facts = lista.filter(a => a.tipo === 'factura');
    if (facts.length) {
      const ult = facts.reduce((a, b) => ((b.ts || 0) > (a.ts || 0) ? b : a));
      return { estado: 'con', n: lista.length, ts: ult.ts, por: ult.por };
    }
    return { estado: lista.length ? 'otros' : 'sin', n: lista.length };
  };

  window.registrarAdjuntoOC = async function (nroOC, registro) {
    const key  = String(nroOC).replace(/-/g, '');
    const resp = await fetch(_base() + '/historial/' + key + '/adjuntos.json', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(registro)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Estado inicial de `adjuntos` para las OC anteriores al nodo. Hasta ahora la
  // única huella de una carga era el evento del feed de Novedades, que guarda el
  // nroOC y nunca se poda. Los eventos viejos son 'adjunto' (podían ser factura
  // o cualquier otra cosa): se siembran como 'desconocido' para no afirmar de
  // más. Corre una sola vez —la marca queda en /drive_config— y escribe hoja por
  // hoja, así nunca pisa lo que ya esté registrado.
  // Devuelve el mapa { keyOC: { idRegistro: registro } } que sembró, o null.
  window.sembrarAdjuntosDesdeActividad = async function (ocs) {
    const base = _base();
    try {
      const flag = await (await fetch(base + '/drive_config/adjuntosSembrados.json')).json();
      if (flag === true) return null;

      const eventos = (await (await fetch(base + '/actividad.json')).json()) || {};

      // Sólo OC que existen hoy: un evento puede sobrevivir a su OC borrada.
      const vivas = new Set((ocs || []).map(oc => String(oc.nroOC).replace(/-/g, '')));
      const mapa  = {};
      const patch = {};

      Object.values(eventos).forEach(e => {
        if (!e || !e.nroOC || (e.tipo !== 'factura' && e.tipo !== 'adjunto')) return;
        const key = String(e.nroOC).replace(/-/g, '');
        if (!vivas.has(key)) return;
        const ts  = e.timestamp || 0;
        const id  = 'act_' + ts;   // determinista: sembrar dos veces no duplica
        const reg = {
          tipo:   e.tipo === 'factura' ? 'factura' : 'desconocido',
          nombre: String(e.detalle || '').split(' · ')[0] || '',
          ts,
          por:    e.usuario?.nombre || ''
        };
        (mapa[key] = mapa[key] || {})[id] = reg;
        patch[`${key}/adjuntos/${id}`]    = reg;
      });

      if (Object.keys(patch).length) {
        const resp = await fetch(base + '/historial.json', {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify(patch)
        });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
      }

      await fetch(base + '/drive_config/adjuntosSembrados.json', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: 'true'
      });
      return mapa;
    } catch (e) {
      console.warn('sembrarAdjuntosDesdeActividad:', e);
      return null;   // best-effort: sin siembra, la lista muestra "sin datos"
    }
  };
})();

// ─── Gestión de Equipos ─────────────────────────────
(function () {
  const _base = () => FIREBASE_CONFIG.databaseURL;
  const _sort = (a, b) => a.codigo.localeCompare(b.codigo, 'es', { numeric: true });

  // Equipos activos para el desplegable de nuevas OC.
  window.getEquiposActivos = async function () {
    const resp = await fetch(_base() + '/equipos.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .filter(([, e]) => e && e.codigo && e.activo)
      .map(([key, e]) => ({ key, codigo: e.codigo, tipo: e.tipo || '', patente: e.patente || '' }))
      .sort(_sort);
  };

  // Todos los equipos (admin).
  window.getAllEquipos = async function () {
    const resp = await fetch(_base() + '/equipos.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .filter(([, e]) => e && e.codigo)
      .map(([key, e]) => ({ key, ...e }))
      .sort(_sort);
  };

  window.saveEquipo = async function (key, data) {
    const resp = await fetch(_base() + '/equipos/' + key + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(data)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.patchEquipo = async function (key, fields) {
    const resp = await fetch(_base() + '/equipos/' + key + '.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.deleteEquipo = async function (key) {
    const resp = await fetch(_base() + '/equipos/' + key + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Alta masiva (importación de lista inicial). Usa PATCH para no borrar lo existente.
  window.bulkSaveEquipos = async function (obj) {
    const resp = await fetch(_base() + '/equipos.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(obj)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Un solo equipo por su key (para la ficha).
  window.getEquipo = async function (key) {
    const resp = await fetch(_base() + '/equipos/' + key + '.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const e = await resp.json();
    return e ? { key, ...e } : null;
  };

  // Foto del equipo (dataURL base64). Se guarda en un nodo aparte
  // (/equipos_fotos/{key}) para no engordar el listado, que baja todos los equipos.
  window.getEquipoFoto = async function (key) {
    const resp = await fetch(_base() + '/equipos_fotos/' + key + '.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    return data && data.foto ? data.foto : null;
  };

  // Claves de los equipos que tienen foto, sin bajar las fotos (shallow): el
  // mosaico de Equipos pide después sólo las que se ven.
  window.getEquiposConFoto = async function () {
    const resp = await fetch(_base() + '/equipos_fotos.json?shallow=true');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return new Set(Object.keys((await resp.json()) || {}));
  };

  window.saveEquipoFoto = async function (key, dataURL) {
    const resp = await fetch(_base() + '/equipos_fotos/' + key + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ foto: dataURL })
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.deleteEquipoFoto = async function (key) {
    const resp = await fetch(_base() + '/equipos_fotos/' + key + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Documentación del equipo (archivos en Drive). Nodo aparte
  // (/equipos_docs/{key}) por el mismo motivo que la foto, y porque
  // saveEquipo/bulkSaveEquipos hacen PUT del equipo entero: guardado ahí, el
  // folderId se perdería al renombrar o reimportar.
  //   { folderId, archivos: { {id}: { texto, nombre, fileId, mime, size, subidoPor, fecha } } }
  window.getEquipoDocs = async function (key) {
    const resp = await fetch(_base() + '/equipos_docs/' + key + '.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const d = (await resp.json()) || {};
    const archivos = Object.entries(d.archivos || {})
      .map(([id, a]) => ({ id, ...a }))
      .sort((a, b) => (b.fecha || 0) - (a.fecha || 0));
    return { folderId: d.folderId || null, archivos };
  };

  window.setEquipoDocsFolder = async function (key, folderId) {
    const resp = await fetch(_base() + '/equipos_docs/' + key + '/folderId.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(folderId)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.addEquipoArchivo = async function (key, data) {
    const resp = await fetch(_base() + '/equipos_docs/' + key + '/archivos.json', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(data)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return (await resp.json()).name;
  };

  window.patchEquipoArchivo = async function (key, id, fields) {
    const resp = await fetch(_base() + '/equipos_docs/' + key + '/archivos/' + id + '.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.deleteEquipoArchivo = async function (key, id) {
    const resp = await fetch(_base() + '/equipos_docs/' + key + '/archivos/' + id + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Al cambiar el código del equipo cambia la clave: mudar el nodo entero.
  window.moveEquipoDocs = async function (fromKey, toKey) {
    const r = await fetch(_base() + '/equipos_docs/' + fromKey + '.json');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    if (!data) return;
    const w = await fetch(_base() + '/equipos_docs/' + toKey + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(data)
    });
    if (!w.ok) throw new Error('HTTP ' + w.status);
    await fetch(_base() + '/equipos_docs/' + fromKey + '.json', { method: 'DELETE' });
  };
})();

// ─── Gestión de Usuarios ────────────────────────────
(function () {
  const _base = () => FIREBASE_CONFIG.databaseURL;

  window.getUsuariosActivos = async function () {
    const resp = await fetch(_base() + '/usuarios.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .filter(([, u]) => u && u.nombre && u.activo)
      .map(([codigo, u]) => ({ codigo, nombre: u.nombre, autorizaDesde: u.autorizaDesde || null }))
      .sort((a, b) => a.codigo.localeCompare(b.codigo));
  };

  window.getAllUsuarios = async function () {
    const resp = await fetch(_base() + '/usuarios.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .filter(([, u]) => u && u.nombre)
      .map(([codigo, u]) => ({ codigo, ...u }))
      .sort((a, b) => a.codigo.localeCompare(b.codigo));
  };

  window.getUsuario = async function (codigo) {
    const resp = await fetch(_base() + '/usuarios/' + codigo + '.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return await resp.json();
  };

  window.saveUsuario = async function (codigo, data) {
    const resp = await fetch(_base() + '/usuarios/' + codigo + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(data)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.patchUsuario = async function (codigo, fields) {
    const resp = await fetch(_base() + '/usuarios/' + codigo + '.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Nombre con el que cada uno firma las OC (Perfil → «Tu nombre en las OC»):
  // va debajo de la firma en el PDF. Las listas siguen con `nombre`. Queda en
  // caché porque el PDF se arma también sin conexión; vacío = se usa `nombre`.
  const _kNombreOC = codigo => 'vimeco_nombre_oc:' + codigo;
  window.nombreOCGuardado = function (codigo) {
    try { return localStorage.getItem(_kNombreOC(codigo)) || ''; } catch (_) { return ''; }
  };
  window.recordarNombreOC = function (codigo, nombre) {
    try { nombre ? localStorage.setItem(_kNombreOC(codigo), nombre) : localStorage.removeItem(_kNombreOC(codigo)); } catch (_) {}
  };
  window.cargarNombreOC = async function (codigo) {
    const u = await getUsuario(codigo);
    const n = String((u && u.nombreOC) || '').trim();
    recordarNombreOC(codigo, n);
    return n;
  };
})();

// ─── Caja Chica ──────────────────────────────────────
(function () {
  const _base = () => FIREBASE_CONFIG.databaseURL;

  function _genKey() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  async function _fbFetch(url, opts) {
    const resp = await fetch(url, opts);
    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(`HTTP ${resp.status} — ${body.substring(0, 120)}`);
    }
    return resp;
  }

  window.getCajaMovimientos = async function (userId) {
    const resp = await _fbFetch(_base() + '/cajas/' + userId + '/movimientos.json');
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .map(([key, m]) => ({ key, ...m }))
      // Por fecha del movimiento (desc); a igual fecha, el más reciente primero
      .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')) || (b.timestamp || 0) - (a.timestamp || 0));
  };

  // Todas las cajas de una vez, para el tablero de administración:
  // { movimientos: { codigo: [movimientos] }, cierres: { codigo: { 'YYYY-MM': cierre } } }.
  window.getTodasLasCajas = async function () {
    const resp = await _fbFetch(_base() + '/cajas.json');
    const data = await resp.json();
    const movimientos = {}, cierres = {};
    Object.entries(data || {}).forEach(([codigo, c]) => {
      movimientos[codigo] = Object.entries(c?.movimientos || {}).map(([key, m]) => ({ key, ...m }));
      if (c?.cierres) cierres[codigo] = c.cierres;
    });
    return { movimientos, cierres };
  };

  // Cierres de mes de una caja: { 'YYYY-MM': { por, ts, saldo, ... } }. El cierre
  // es un comprobante: no bloquea los movimientos del mes.
  window.getCajaCierres = async function (userId) {
    const resp = await _fbFetch(_base() + '/cajas/' + userId + '/cierres.json');
    return (await resp.json()) || {};
  };

  window.saveCajaCierre = async function (userId, mes, cierre) {
    await _fbFetch(_base() + '/cajas/' + userId + '/cierres/' + mes + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(cierre)
    });
  };

  window.deleteCajaCierre = async function (userId, mes) {
    await _fbFetch(_base() + '/cajas/' + userId + '/cierres/' + mes + '.json', { method: 'DELETE' });
  };

  window.saveCajaMovimiento = async function (userId, movimiento) {
    const key  = _genKey();
    await _fbFetch(_base() + '/cajas/' + userId + '/movimientos/' + key + '.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ ...movimiento, timestamp: Date.now() })
    });
    return key;
  };

  window.deleteCajaMovimiento = async function (userId, key) {
    await _fbFetch(_base() + '/cajas/' + userId + '/movimientos/' + key + '.json', {
      method: 'DELETE'
    });
  };

  window.patchCajaMovimiento = async function (userId, key, fields) {
    await _fbFetch(_base() + '/cajas/' + userId + '/movimientos/' + key + '.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
  };

  window.getCategoriasCaja = async function () {
    const resp = await _fbFetch(_base() + '/categorias_caja.json');
    const data = await resp.json();
    if (!data) return [];
    return Array.isArray(data) ? data.filter(Boolean) : Object.values(data).filter(Boolean);
  };

  window.saveCategoriasCaja = async function (categorias) {
    await _fbFetch(_base() + '/categorias_caja.json', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(categorias)
    });
  };
})();

// ─── Feed de Actividad (Novedades para admins) ───────
(function () {
  const _base = () => FIREBASE_CONFIG.databaseURL;

  // Registra un evento de actividad. Best-effort: nunca debe romper el flujo
  // que lo invoca. Reintenta ante un corte de red breve (le pasó a la OC
  // 0005-00000194: se subió bien a Drive pero la novedad se perdió sin dejar
  // rastro porque el único intento coincidió con un corte transitorio).
  // evento = { tipo:'oc'|'adjunto'|'caja', usuario:{codigo,nombre}, titulo, detalle, driveUrl }
  window.logActivity = async function (evento) {
    const body = JSON.stringify({ ...evento, timestamp: evento.timestamp || Date.now() });
    // POST → Firebase genera una push-key única, evitando colisiones
    const post = () => fetch(_base() + '/actividad.json', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body
    });
    for (let intento = 0; intento < 3; intento++) {
      try { return await post(); }
      catch (_) { await new Promise(r => setTimeout(r, 600 * (intento + 1))); }
    }
  };

  // Registra la creación/autorización de una OC en el feed. Centralizado acá
  // (no en app.js) para que lo puedan usar tanto el flujo de generar como el
  // de autorizar (antes solo el primero avisaba: una OC firmada nunca dejaba
  // novedad). `opts.usuario`/`opts.timestamp` permiten rellenar con los datos
  // originales al reconciliar novedades faltantes contra /historial.
  window.logOCActivity = function (nroOC, proveedor, obra, total, folderId, opts = {}) {
    const monto = (parseFloat(total) || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return logActivity({
      tipo:    'oc',
      nroOC,
      usuario: opts.usuario || {
        codigo: sessionStorage.getItem('responsable_code') || '',
        nombre: sessionStorage.getItem('responsable_name') || ''
      },
      titulo:    `OC ${nroOC} — ${proveedor || 'Sin proveedor'}`,
      detalle:   `${obra || 'Sin obra'} · ${opts.moneda === 'USD' ? 'US$' : '$'} ${monto}`,
      driveUrl:  folderId ? `https://drive.google.com/drive/folders/${folderId}` : '',
      timestamp: opts.timestamp || Date.now()
    });
  };

  // ¿Un admin borró a propósito la novedad de esta OC? La marca la deja
  // tombstoneNovedadOC en el registro del historial.
  async function _novedadOCBorrada(nroOC) {
    try {
      const resp = await fetch(
        _base() + '/historial/' + String(nroOC).replace(/-/g, '') + '/novedad_borrada.json');
      if (!resp.ok) return false;
      return (await resp.json()) === true;
    } catch (_) { return false; }
  }

  // Igual que logOCActivity pero para los caminos de reintento (cola offline):
  // si la OC ya tiene su tarjeta —la pudo crear la reconciliación de Novedades
  // mientras la subida seguía pendiente— no publica otra, sólo le completa el
  // link a Drive si le faltaba. Best-effort, como todo el feed.
  window.logOCActivityOnce = async function (nroOC, proveedor, obra, total, folderId) {
    let previa = null;
    try {
      const eventos = await getActividad(null);
      previa = eventos.find(e => e.tipo === 'oc' && e.nroOC === nroOC);
    } catch (_) { /* sin lectura, mejor publicar que perder la novedad */ }

    if (!previa) {
      // Que no haya tarjeta también puede ser porque la borraron: publicarla
      // ahora la haría volver, que es justo lo que la lápida evita.
      if (await _novedadOCBorrada(nroOC)) return;
      return logOCActivity(nroOC, proveedor, obra, total, folderId);
    }
    if (folderId && !previa.driveUrl) {
      try {
        await patchActividad(previa.key, {
          driveUrl: `https://drive.google.com/drive/folders/${folderId}`
        });
      } catch (_) {}
    }
  };

  // Corrige un evento ya publicado. Se usa para rellenar el link a Drive de una
  // novedad que nació sin él: la tarjeta guarda la URL al crearse, así que una
  // OC que se respalda después (subida registrada tarde, o resubida desde el
  // panel) quedaba "sin link" para siempre aunque su PDF ya estuviera en Drive.
  window.patchActividad = async function (key, fields) {
    const resp = await fetch(_base() + '/actividad/' + key + '.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Borra un evento de actividad (solo Administración). Afecta a todos.
  window.deleteActividad = async function (key) {
    const resp = await fetch(_base() + '/actividad/' + key + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // "Lápida": marca una OC para que la reconciliación NO regenere su novedad
  // después de que un admin la borró a propósito. Sin esto, toda OC que siga en
  // /historial (típico de las de prueba con obra libre) revive su novedad al
  // reabrir Novedades.
  // La marca vive en el propio registro de /historial —contra el que ya se
  // reconcilia— y no en un nodo aparte: las reglas de la base sólo habilitan los
  // nodos existentes, así que el /actividad_oc_borradas de v157 respondía 401 y
  // la lápida nunca llegaba a escribirse (silenciosamente: el PUT no miraba la
  // respuesta). Por eso la novedad seguía volviendo en cada apertura.
  window.tombstoneNovedadOC = async function (nroOC) {
    if (!nroOC) return;
    const url = _base() + '/historial/' + String(nroOC).replace(/-/g, '') + '.json';
    // Si la OC ya no está en el historial no hay nada que pueda revivir: no se
    // crea un registro fantasma sólo para dejar la marca.
    const actual = await fetch(url);
    if (!actual.ok || (await actual.json()) === null) return;
    const resp = await fetch(url, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ novedad_borrada: true })
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // Borra del feed todas las novedades de una OC. Se usa al borrar la OC del
  // historial: si no, su tarjeta queda huérfana en Novedades apuntando a una
  // orden que ya no existe. Incluye las novedades viejas sin campo `nroOC`
  // (sólo se pueden reconocer por el título).
  window.deleteNovedadesDeOC = async function (nroOC) {
    if (!nroOC) return 0;
    const eventos = await getActividad(null);
    const suyas = eventos.filter(e =>
      e.tipo === 'oc' && (e.nroOC === nroOC || (e.titulo || '').includes(nroOC)));
    for (const e of suyas) {
      try { await deleteActividad(e.key); } catch (_) {}
    }
    return suyas.length;
  };

  // Devuelve los eventos de los últimos `dias` días, más recientes primero.
  // `dias = null` devuelve el feed completo (la página filtra por fecha).
  window.getActividad = async function (dias = 7) {
    const resp = await fetch(_base() + '/actividad.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    const desde = dias ? Date.now() - dias * 86400000 : 0;
    return Object.entries(data)
      .map(([key, e]) => ({ key, ...e }))
      .filter(e => e && (e.timestamp || 0) >= desde)
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  };

  // Vistas de Novedades de un usuario (las comparten la página y el badge del
  // menú): las claves marcadas y un corte, todo lo anterior cuenta como visto.
  // Hasta v272 las vistas se descartaban a los 7 días; el corte arranca 7 días
  // atrás la primera vez para no volver a mostrar sin ver lo que ya se vio.
  window.vistasNovedades = function (code) {
    let keys = [], hasta = 0;
    try { keys = JSON.parse(localStorage.getItem('vimeco_actividad_vistas_' + code) || '[]'); } catch (_) {}
    try { hasta = Number(localStorage.getItem('vimeco_actividad_vistas_hasta_' + code)) || 0; } catch (_) {}
    if (!hasta) {
      hasta = Date.now() - 7 * 86400000;
      try { localStorage.setItem('vimeco_actividad_vistas_hasta_' + code, String(hasta)); } catch (_) {}
    }
    return { seen: new Set(keys), hasta };
  };

  // Período elegido en Novedades (por defecto, los últimos 7 días).
  window.rangoNovedades = function (code) {
    const range = { preset: '7', desde: '', hasta: '' };
    try { Object.assign(range, JSON.parse(localStorage.getItem('vimeco_actividad_rango_' + code) || 'null') || {}); } catch (_) {}
    return range;
  };

  // Límites del período, en timestamps.
  window.limitesRangoNovedades = function (range) {
    if (range.preset === 'all') return { from: 0, to: Infinity };
    if (range.preset === 'custom') {
      return {
        from: range.desde ? new Date(range.desde + 'T00:00:00').getTime() : 0,
        to:   range.hasta ? new Date(range.hasta + 'T23:59:59').getTime() : Infinity
      };
    }
    return { from: Date.now() - Number(range.preset) * 86400000, to: Infinity };
  };
})();

// ─── Módulo Personal (Jefe de Obra) ──────────────────
(function () {
  const _base = () => FIREBASE_CONFIG.databaseURL;

  function _genKey() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  async function _get(path) {
    const resp = await fetch(_base() + path);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return await resp.json();
  }
  async function _put(path, data) {
    const resp = await fetch(_base() + path, {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(data)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  }
  async function _patch(path, fields) {
    const resp = await fetch(_base() + path, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  }

  // --- Personal (padrón global) ---
  window.getPersonal = async function () {
    const data = await _get('/personal.json');
    if (!data) return [];
    return Object.entries(data)
      .filter(([, p]) => p && p.apellido)
      .map(([id, p]) => ({ id, ...p }))
      .sort((a, b) => (a.apellido + a.nombre).localeCompare(b.apellido + b.nombre));
  };

  // Personal asignado a una obra
  window.getPersonalDeObra = async function (obraKey) {
    const all = await window.getPersonal();
    return all.filter(p => p.obras && p.obras[obraKey]);
  };

  window.savePersonal = async function (data) {
    const id = _genKey();
    await _put('/personal/' + id + '.json', { ...data, creadoEn: Date.now() });
    return id;
  };

  window.patchPersonal = async function (id, fields) {
    await _patch('/personal/' + id + '.json', fields);
  };

  // --- Constantes por obra ---
  window.getConstantesObra = async function (obraKey) {
    const data = await _get('/obras/' + obraKey + '/constantes.json');
    return data || { jornadaHoras: 8, valorComida: 0 };
  };
  window.patchConstantesObra = async function (obraKey, fields) {
    await _patch('/obras/' + obraKey + '/constantes.json', fields);
  };

  // --- Jefes por obra / obras de un jefe ---
  // codigos = array de códigos de usuario → se guarda como objeto {codigo:true}
  window.setJefesObra = async function (obraKey, codigos) {
    const obj = {};
    (codigos || []).forEach(c => { obj[c] = true; });
    await _put('/obras/' + obraKey + '/jefes.json', obj);
  };

  // Qué OC ve cada uno en Historial, Facturas y Remitos: 0000 y admin, todas;
  // el Jefe de Obra, además de las propias, todas las de las obras que tiene
  // asignadas, las haya emitido quien sea. Cuentan también las obras inactivas:
  // una obra terminada sigue teniendo sus OC. La OC guarda el nombre de la
  // obra (no la clave), así que se compara por nombre.
  window.normObraNombre = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  window.esDeObrasJefe  = (oc, obrasJefe) => !!obrasJefe && !!oc?.obra && obrasJefe.has(normObraNombre(oc.obra));

  window.alcanceOC = async function (codigo) {
    if (codigo === '0000') return { isAdmin: true, obrasJefe: null };
    let u = null;
    try { u = await getUsuario(codigo); } catch (_) {}
    if (u && u.admin) return { isAdmin: true, obrasJefe: null };
    if (!(u && u.jefeObra)) return { isAdmin: false, obrasJefe: null };
    let obras = null;
    try { obras = await _get('/obras.json'); } catch (_) {}
    const set = new Set(Object.values(obras || {})
      .filter(o => o && o.nombre && o.jefes && o.jefes[codigo])
      .map(o => normObraNombre(o.nombre)));
    return { isAdmin: false, obrasJefe: set.size ? set : null };
  };

  // Permiso Personal: sólo lo puede tener un Jefe de Obra. Los jefes de antes de
  // que fuera un permiso aparte no lo tienen cargado y lo conservan.
  window.tienePersonal = u => !!(u && u.jefeObra && u.personal !== false);

  window.getObrasDeJefe = async function (codigo) {
    const data = await _get('/obras.json');
    if (!data) return [];
    return Object.entries(data)
      .filter(([, o]) => o && o.nombre && o.activa && o.jefes && o.jefes[codigo])
      .map(([key, o]) => ({ key, nombre: o.nombre, lugar_entrega: o.lugar_entrega || '', categoria: o.categoria || null }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  };

  // --- Categorías de personal --- (array de strings)
  window.getCategoriasPersonal = async function () {
    const data = await _get('/personal_config/categorias.json');
    if (!data) return [];
    return Array.isArray(data) ? data.filter(Boolean) : Object.values(data).filter(Boolean);
  };
  window.saveCategoriasPersonal = async function (cats) {
    await _put('/personal_config/categorias.json', cats);
  };

  // --- Valores por categoría (UOCRA, carga mensual manual) ---
  // Estructura: /personal_config/valores/{YYYY-MM}/{categoria}: valorHora
  // Firebase no admite . $ # [ ] / en las claves → se sanitizan los nombres.
  window.sanitizeCatKey = function (cat) {
    return String(cat || '').replace(/[.#$/\[\]]/g, '_');
  };
  // Todos los meses cargados: { "YYYY-MM": { catKey: valorHora } }
  window.getValoresCategoriasTodos = async function () {
    return (await _get('/personal_config/valores.json')) || {};
  };
  window.getValoresCategorias = async function (mes) {
    return (await _get('/personal_config/valores/' + mes + '.json')) || {};
  };
  window.saveValoresCategorias = async function (mes, valores) {
    await _put('/personal_config/valores/' + mes + '.json', valores);
  };

  // --- Feriados --- { "YYYY-MM-DD": "Nombre" }
  window.getFeriados = async function () {
    const data = await _get('/personal_config/feriados.json');
    return data || {};
  };
  window.saveFeriados = async function (feriados) {
    await _put('/personal_config/feriados.json', feriados);
  };

  // --- Partes diarios ---
  // Estructura: /partes/{obraKey}/{YYYY-MM-DD}/{ items:{personalId:{...}}, _meta:{validado,...} }
  window.getParte = async function (obraKey, fecha) {
    const data = await _get('/partes/' + obraKey + '/' + fecha + '.json');
    return data || { items: {}, _meta: { validado: false } };
  };

  // _meta de todas las fechas (para pintar el calendario)
  window.getPartesMeta = async function (obraKey) {
    const data = await _get('/partes/' + obraKey + '.json');
    if (!data) return {};
    const out = {};
    Object.entries(data).forEach(([fecha, p]) => {
      out[fecha] = (p && p._meta) || { validado: false };
    });
    return out;
  };

  // Partes completos (items + _meta) de un rango de fechas [isoStart, isoEnd]
  // Devuelve { "YYYY-MM-DD": { items:{...}, _meta:{...} } } (para el reporte de quincena)
  window.getPartesRango = async function (obraKey, isoStart, isoEnd) {
    const data = await _get('/partes/' + obraKey + '.json');
    if (!data) return {};
    const out = {};
    Object.entries(data).forEach(([fecha, p]) => {
      if (fecha >= isoStart && fecha <= isoEnd) out[fecha] = p || {};
    });
    return out;
  };

  // Guarda todos los items del día de una (fuente única de verdad de la tabla)
  window.saveParteDia = async function (obraKey, fecha, items) {
    await _put('/partes/' + obraKey + '/' + fecha + '/items.json', items || {});
  };

  window.setValidadoDia = async function (obraKey, fecha, validado, codigo) {
    await _put('/partes/' + obraKey + '/' + fecha + '/_meta.json', {
      validado:    !!validado,
      validadoPor: validado ? (codigo || '') : null,
      validadoEn:  validado ? Date.now()    : null
    });
  };

  // --- Cierres de quincena --- /cierres/{obraKey}/{quincenaId}  (ej "2026-06-Q2")
  window.getCierre = async function (obraKey, quincenaId) {
    return (await _get('/cierres/' + obraKey + '/' + quincenaId + '.json')) || null;
  };
  window.cerrarQuincena = async function (obraKey, quincenaId, codigo) {
    await _put('/cierres/' + obraKey + '/' + quincenaId + '.json', {
      cerrado: true, cerradoPor: codigo || '', cerradoEn: Date.now()
    });
  };
  window.reabrirQuincena = async function (obraKey, quincenaId) {
    const resp = await fetch(_base() + '/cierres/' + obraKey + '/' + quincenaId + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };
})();

// ─── Remitos (control de entregas sobre las OC) ───────
(function () {
  const _base = () => FIREBASE_CONFIG.databaseURL;

  // POST → Firebase genera la push-key. Devuelve la key del remito creado.
  window.saveRemito = async function (remito) {
    const resp = await fetch(_base() + '/remitos.json', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ ...remito, timestamp: remito.timestamp || Date.now() })
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return (await resp.json()).name;
  };

  // Devuelve TODOS los remitos, sin filtrar por usuario. El filtro de
  // visibilidad (cada uno ve los suyos, el admin todos) es de la vista: lo que
  // ya se entregó de una OC se calcula sobre todos sus remitos, los haya
  // cargado quien los haya cargado. Filtrar acá daría cantidades pendientes
  // distintas según quién mire.
  window.getRemitos = async function () {
    const resp = await fetch(_base() + '/remitos.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .map(([key, r]) => ({ ...r, key }))
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  };

  window.patchRemito = async function (key, fields) {
    const resp = await fetch(_base() + '/remitos/' + key + '.json', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.deleteRemito = async function (key) {
    const resp = await fetch(_base() + '/remitos/' + key + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  // ── Cotizaciones: comparar presupuestos (estructura en js/cotizacionCalc.js) ──
  window.getCotizaciones = async function () {
    const resp = await fetch(_base() + '/cotizaciones.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (!data) return [];
    return Object.entries(data)
      .map(([id, c]) => ({ ...c, id }))
      .sort((a, b) => (b.ts || 0) - (a.ts || 0));
  };

  window.getCotizacion = async function (id) {
    const resp = await fetch(_base() + '/cotizaciones/' + id + '.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const c = await resp.json();
    return c ? { ...c, id } : null;
  };

  // POST: la clave la pone Firebase (ordenada por fecha, sin choques entre dispositivos).
  window.crearCotizacion = async function (data) {
    const resp = await fetch(_base() + '/cotizaciones.json', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return (await resp.json()).name;
  };

  // `ruta` relativa a la cotización ('' = la raíz), para no pisar lo que otro
  // esté cargando en la misma: cada presupuesto se escribe en su propio nodo.
  window.patchCotizacion = async function (id, fields, ruta = '') {
    const resp = await fetch(_base() + '/cotizaciones/' + id + (ruta ? '/' + ruta : '') + '.json', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };

  window.deleteCotizacion = async function (id, ruta = '') {
    const resp = await fetch(_base() + '/cotizaciones/' + id + (ruta ? '/' + ruta : '') + '.json', { method: 'DELETE' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  };
})();
