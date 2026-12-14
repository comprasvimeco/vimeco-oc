/* global FIREBASE_CONFIG, LOGO_BASE64 */
/* Empresas que emiten Órdenes de Compra: VIMECO y las que se carguen en
 * Administración → Empresas (por ejemplo, un consorcio de cooperación).
 *
 * Todo vive bajo un solo nodo de la base, `/empresas`:
 *   /empresas/datos/{id}     razón social, CUIT, domicilio… y `prefijo`
 *   /empresas/logos/{id}     { dataURL, w, h } — aparte porque pesa decenas de KB
 *   /empresas/contador/{id}  último número de OC usado por esa empresa
 *
 * VIMECO (`vimeco`) existe siempre, aunque la base no tenga nada: sus datos son
 * los de EMPRESA_VIMECO (lo que antes estaba fijo en ocGenerator.js) y lo que se
 * guarde en /empresas/datos/vimeco los pisa campo por campo. Sigue con su número
 * de siempre (`{código}-{8 dígitos}`, contador /oc_counter). Las demás llevan su
 * propia serie: `{prefijo}{2 últimos dígitos del código}-{6 dígitos}`, por
 * ejemplo VC01-000001.
 *
 * Quién emite para cuál: `/usuarios/{código}/empresas` = { vimeco: true, vc: true }.
 * Sin ese campo, sólo VIMECO (así quedan todos los usuarios de antes). 0000, todas.
 *
 * Como el PDF se arma sin red, lo último leído queda en localStorage y
 * `EMPRESAS` está disponible apenas carga este script. */

const EMPRESA_VIMECO = {
  id:              'vimeco',
  nombre:          'VIMECO S.A.',
  prefijo:         '',
  cuit:            '30-50424533-7',
  ingBruto:        '904-230008-9',
  ingBrutoReg:     'Conv. Mult.',
  inicioActividad: '01/04/96',
  dir1:            'Bv. Rivadavia N° 3450',
  dir2:            'B° Los Boulevares',
  ciudad:          '(5147) Córdoba - Argentina',
  telFax:          'Tel. / Fax (0351) 4759009',
  email:           'matiaspes@vimeco.com.ar',
  iva:             'Responsable Inscripto'
};
// Los campos que salen en el PDF (y se copian en cada OC al emitirla).
// ingBrutoReg: cómo está inscripta en Ingresos Brutos, tal como va en el PDF («Ing. Brutos Conv. Mult.: …»
// o «Ing. Brutos Córdoba: …»). Sin el campo (las guardadas antes), Convenio Multilateral.
const EMPRESA_CAMPOS = ['nombre', 'cuit', 'ingBruto', 'ingBrutoReg', 'inicioActividad', 'dir1', 'dir2', 'ciudad', 'telFax', 'email', 'iva'];

(function () {
  'use strict';

  const _base = () => FIREBASE_CONFIG.databaseURL + '/empresas';
  const _K_DATOS = 'vimeco_empresas';
  const _K_LOGOS = 'vimeco_empresas_logos';
  const _K_MIAS  = 'vimeco_mis_empresas_';

  const _leer = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } };
  const _guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  // Un campo que quedó vacío en la base no borra el de VIMECO.
  function _armar(datos) {
    const out = [];
    const d = datos || {};
    const vim = { ...EMPRESA_VIMECO };
    Object.entries(d.vimeco || {}).forEach(([k, v]) => {
      if (k !== 'id' && k !== 'prefijo' && v != null && String(v).trim() !== '') vim[k] = v;
    });
    out.push(vim);
    Object.entries(d).forEach(([id, e]) => {
      if (id === 'vimeco' || !e || !e.nombre) return;
      out.push({ ...e, id, prefijo: String(e.prefijo || '').toUpperCase() });
    });
    // VIMECO primero; después las activas por nombre y al final las dadas de baja.
    return [out[0], ...out.slice(1).sort((a, b) => (a.inactiva ? 1 : 0) - (b.inactiva ? 1 : 0) || a.nombre.localeCompare(b.nombre))];
  }

  window.EMPRESAS = _armar(_leer(_K_DATOS));
  let _logos = _leer(_K_LOGOS) || {};

  window.empresasTodas = () => window.EMPRESAS;
  window.empresaPorId  = id => window.EMPRESAS.find(e => e.id === (id || 'vimeco')) || null;

  // { dataURL, w, h } o null. VIMECO, si no se le subió otro, usa el de siempre.
  window.logoDeEmpresa = function (id) {
    const l = _logos[id || 'vimeco'];
    if (l && l.dataURL) return l;
    if ((id || 'vimeco') === 'vimeco' && typeof LOGO_BASE64 !== 'undefined' && LOGO_BASE64)
      return { dataURL: LOGO_BASE64, w: 400, h: 82 };
    return null;
  };

  // Lee datos y logos de la base. Si falla (sin red, o la regla de /empresas
  // todavía no está), queda lo del caché: como mínimo, VIMECO.
  let _carga = null;
  window.cargarEmpresas = function () {
    if (_carga) return _carga;
    _carga = (async () => {
      try {
        const r = await fetch(_base() + '/datos.json');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const datos = await r.json();
        _guardar(_K_DATOS, datos || {});
        window.EMPRESAS = _armar(datos);
      } catch (e) { console.warn('cargarEmpresas:', e.message); }
      try {
        const r = await fetch(_base() + '/logos.json');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        _logos = (await r.json()) || {};
        _guardar(_K_LOGOS, _logos);
      } catch (_) {}
      return window.EMPRESAS;
    })();
    return _carga;
  };

  // Empresas para las que puede emitir `u` (registro de /usuarios). Las dadas de
  // baja no se ofrecen. Si no le queda ninguna, VIMECO.
  window.empresasDeUsuario = function (u, codigo) {
    const activas = window.EMPRESAS.filter(e => !e.inactiva);
    if ((codigo || (u && u.codigo)) === '0000') return activas;
    const marcadas = u && u.empresas;
    const lista = marcadas ? activas.filter(e => marcadas[e.id]) : activas.filter(e => e.id === 'vimeco');
    return lista.length ? lista : [window.empresaPorId('vimeco')];
  };

  // Las del usuario de la sesión. Recuerda la última respuesta para cuando no hay red.
  window.misEmpresas = async function (codigo) {
    await window.cargarEmpresas();
    let marcadas = _leer(_K_MIAS + codigo);
    try {
      const u = typeof getUsuario === 'function' ? await getUsuario(codigo) : null;
      if (u) { marcadas = u.empresas || null; _guardar(_K_MIAS + codigo, marcadas); }
    } catch (_) {}
    return window.empresasDeUsuario({ empresas: marcadas }, codigo);
  };

  // Lo que se guarda en la OC: los datos impresos tal como estaban al emitirla.
  window.copiaEmpresaOC = function (e) {
    const out = { id: e.id };
    EMPRESA_CAMPOS.forEach(k => { out[k] = e[k] || ''; });
    return out;
  };

  // Los datos con que se imprime una OC: la copia que guardó, o los de VIMECO
  // (las OC anteriores a las empresas no tienen copia).
  window.empresaDeOC = function (data) {
    const c = data && data.empresa;
    if (c && c.nombre) return c;
    return window.empresaPorId('vimeco');
  };

  // ---- Número de OC ----
  const pad = (n, d) => String(n).padStart(d, '0');
  window.formatNroEmpresa = function (empresa, codigo, seq) {
    return `${empresa.prefijo}${String(codigo || '0001').slice(-2)}-${pad(seq, 6)}`;
  };

  const _kCont = id => 'vimeco_oc_counter_' + id;
  const _urlCont = id => _base() + '/contador/' + encodeURIComponent(id) + '.json';

  window.readNextEmpresaSeq = async function (id) {
    try {
      const r = await fetch(_urlCont(id));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const cur = (await r.json()) || 0;
      try { localStorage.setItem(_kCont(id), String(cur)); } catch (_) {}
      return cur + 1;
    } catch (_) {
      return (parseInt(localStorage.getItem(_kCont(id)) || '0', 10) || 0) + 1;
    }
  };

  // Igual que claimNextOCSeq (firebase.js): incremento con ETag; sin red, el
  // último conocido + 1.
  window.claimNextEmpresaSeq = async function (id) {
    for (let i = 0; i < 5; i++) {
      let g;
      try { g = await fetch(_urlCont(id), { headers: { 'X-Firebase-ETag': 'true' } }); }
      catch (_) { break; }
      if (!g.ok) throw new Error('HTTP ' + g.status);
      const etag = g.headers.get('ETag');
      const next = ((await g.json()) || 0) + 1;
      let p;
      try {
        p = await fetch(_urlCont(id), { method: 'PUT', headers: { 'Content-Type': 'application/json', 'if-match': etag }, body: String(next) });
      } catch (_) { break; }
      if (p.status === 200) {
        try { localStorage.setItem(_kCont(id), String(next)); } catch (_) {}
        return next;
      }
    }
    const cached = parseInt(localStorage.getItem(_kCont(id)) || '0', 10);
    if (!cached) throw new Error('Sin conexión: no se puede tomar el primer número de esta empresa.');
    try { localStorage.setItem(_kCont(id), String(cached + 1)); } catch (_) {}
    return cached + 1;
  };

  // ---- Escritura (Administración → Empresas) ----
  async function _put(url, val, method = 'PUT') {
    const r = await (window._fetchConTope || fetch)(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(val) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  }
  window.guardarEmpresa = async function (id, datos) {
    await _put(_base() + '/datos/' + encodeURIComponent(id) + '.json', datos);
    _carga = null;
    return window.cargarEmpresas();
  };
  // logo = { dataURL, w, h } o null para quitarlo.
  window.guardarLogoEmpresa = async function (id, logo) {
    await _put(_base() + '/logos/' + encodeURIComponent(id) + '.json', logo);
    if (logo) _logos[id] = logo; else delete _logos[id];
    _guardar(_K_LOGOS, _logos);
  };
  window.leerContadorEmpresa = async function (id) {
    const r = await fetch(_urlCont(id));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return (await r.json()) || 0;
  };
})();
