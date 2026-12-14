/* VIMECO S.A. — Administración → Empresas (solo 0000)
   Las empresas que emiten Órdenes de Compra: VIMECO y las que se agreguen
   (por ejemplo, un consorcio de cooperación). Cada una con los datos que salen
   en el PDF, su logo y su prefijo de numeración. Quién emite para cuál se elige
   en Usuarios. Los datos viven en /empresas (ver js/empresas.js). */

/* global EMPRESA_VIMECO, EMPRESA_CAMPOS, empresasTodas, logoDeEmpresa, cargarEmpresas, guardarEmpresa,
          guardarLogoEmpresa, leerContadorEmpresa, formatNroEmpresa, getAllUsuarios, generateOCBlob,
          showToast, showConfirm, icSvg, escHtml, LOGO_BASE64 */

const $ = id => document.getElementById(id);
const esc = s => escHtml(String(s ?? ''));
const NUEVA = '__nueva';
const IVA_OPCIONES = ['Responsable Inscripto', 'Exento', 'Monotributo'];
// Régimen de Ingresos Brutos: [lo que va en el PDF, lo que se ve en el selector]
const IIBB_OPCIONES = [['Conv. Mult.', 'Convenio Multilateral'], ['Córdoba', 'Local Córdoba']];

// Los campos del formulario: [campo, etiqueta, placeholder, ancho completo]
const FORM = [
  ['nombre',          'Razón social',                 'Ej: Consorcio de Cooperación … ', true],
  ['cuit',            'CUIT',                         '30-12345678-9'],
  ['inicioActividad', 'Inicio de actividad',          'dd/mm/aa'],
  ['ingBruto',        'N° de Ingresos Brutos',        '000-000000-0'],
  ['dir1',            'Calle y número',               'Calle y número', true],
  ['dir2',            'Barrio, piso o depto.',        'Opcional'],
  ['ciudad',          'Localidad y provincia',        '(5000) Córdoba - Argentina']
];

let selId    = null;
let orig     = null;     // lo guardado de la empresa abierta
let draft    = null;     // lo que se está editando
let logoNew  = undefined; // undefined = sin tocar; null = quitar; { dataURL, w, h } = nuevo
let usuarios = [];
let contador = {};       // id → último número usado (para «Próximo número»)

const esVimeco = () => selId === 'vimeco';

function estadoDe(e) {
  const s = {};
  EMPRESA_CAMPOS.forEach(k => { s[k] = e ? String(e[k] || '') : ''; });
  s.prefijo  = e ? String(e.prefijo || '') : '';
  s.inactiva = !!(e && e.inactiva);
  if (!e) s.iva = IVA_OPCIONES[0];
  if (!s.ingBrutoReg) s.ingBrutoReg = IIBB_OPCIONES[0][0];
  return s;
}
function cambios() {
  if (!orig || !draft) return 0;
  let n = Object.keys(draft).filter(k => String(draft[k]).trim() !== String(orig[k]).trim()).length;
  if (logoNew !== undefined) n++;
  return n;
}

// ---- Validaciones ----
// CUIT: 11 dígitos con verificador módulo 11 (pesos 5432765432). null si está incompleto.
function cuitValido(s) {
  const d = String(s || '').replace(/\D/g, '');
  if (d.length !== 11) return null;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((a, p, i) => a + p * +d[i], 0);
  let v = 11 - (suma % 11);
  if (v === 11) v = 0;
  if (v === 10) v = 9;
  return v === +d[10];
}
function errorPrefijo(p) {
  if (esVimeco()) return '';
  if (!/^[A-Z]{2}$/.test(p)) return 'Dos letras, por ejemplo VC.';
  const otra = empresasTodas().find(e => e.id !== selId && e.prefijo === p);
  if (otra) return `Ya lo usa ${otra.nombre}.`;
  return '';
}

// ---- Pintado ----
function logoHtml(id, logo) {
  return logo ? `<img src="${logo.dataURL}" alt="">` : `<b>${esc((empresasTodas().find(e => e.id === id)?.prefijo) || '—')}</b>`;
}
function renderTabs() {
  const tabs = empresasTodas().map(e => `<button type="button" class="em-tab${e.id === selId ? ' on' : ''}${e.inactiva ? ' off' : ''}" data-id="${esc(e.id)}">
      <span class="lg">${logoHtml(e.id, logoDeEmpresa(e.id))}</span>${esc(e.nombre)}${e.inactiva ? ' <small>(de baja)</small>' : ''}</button>`);
  if (selId === NUEVA) tabs.push(`<button type="button" class="em-tab on" data-id="${NUEVA}"><span class="lg"><b>+</b></span>Nueva empresa</button>`);
  $('em-tabs').innerHTML = tabs.join('');
}

function proximoNumero() {
  if (esVimeco()) return 'La de siempre: código de quien la emite y el número general (0001-00002061)';
  const p = draft.prefijo || '??';
  const sig = (contador[selId] || 0) + 1;
  return `${formatNroEmpresa({ prefijo: p }, '0001', sig)} (${p} + los dos últimos dígitos del código de quien la emite)`;
}

function quienesHtml() {
  if (selId === NUEVA) return '<div class="em-nota">Después de guardarla, en <a href="usuarios.html">Usuarios</a> se elige quién puede emitir para ella.</div>';
  const gente = usuarios.filter(u => u.activo !== false && u.codigo !== '0000' &&
    (u.empresas ? !!u.empresas[selId] : esVimeco()));
  return `<div class="em-gente">${gente.length ? gente.map(u => `<span>${esc(u.nombre)}</span>`).join('') : '<span>Nadie todavía</span>'}</div>
    <div class="em-nota">0000 puede siempre. Se cambia en <a href="usuarios.html">Usuarios</a>, en la ficha de cada persona.
    Quien tiene más de una empresa elige para cuál es antes de cargar cada OC.</div>`;
}

function renderFicha() {
  const cont = $('em-ficha');
  if (!draft) { cont.innerHTML = ''; pintarBarra(); return; }
  const v = esVimeco();
  const campo = ([k, lb, ph, full]) => `<div class="em-fld${full ? ' em-full' : ''}"><label for="f-${k}">${lb}</label>
      <input type="text" class="form-control${draft[k] !== orig[k] ? ' chg' : ''}" id="f-${k}" data-k="${k}" value="${esc(draft[k])}" placeholder="${esc(v ? EMPRESA_VIMECO[k] : ph)}" autocomplete="off">
      ${k === 'cuit' ? '<div class="em-help" id="h-cuit"></div>' : ''}</div>`;
  const ivaOps = [...new Set([...IVA_OPCIONES, draft.iva].filter(Boolean))]
    .map(o => `<option${o === draft.iva ? ' selected' : ''}>${esc(o)}</option>`).join('');
  const iibbOps = (IIBB_OPCIONES.some(([o]) => o === draft.ingBrutoReg) ? IIBB_OPCIONES : [...IIBB_OPCIONES, [draft.ingBrutoReg, draft.ingBrutoReg]])
    .map(([o, lb]) => `<option value="${esc(o)}"${o === draft.ingBrutoReg ? ' selected' : ''}>${esc(lb)}</option>`).join('');
  const iibb = `<div class="em-fld"><label for="f-ingBrutoReg">Ingresos Brutos</label>
        <select class="form-control${draft.ingBrutoReg !== orig.ingBrutoReg ? ' chg' : ''}" id="f-ingBrutoReg" data-k="ingBrutoReg">${iibbOps}</select></div>`;
  const logo = logoMostrado();
  const propio = logo && logo.dataURL !== logoVimecoFijo();

  const izq = `<div class="em-card"><div class="em-sec-h"><div><b>Datos que salen en la OC</b>
      <small>${v ? 'Un campo vacío vuelve al dato de siempre.' : 'La razón social va también al pie: «Autorizado por …».'}</small></div></div>
    <div class="em-grid">
      ${campo(FORM[0])}
      ${v ? '' : `<div class="em-fld"><label for="f-prefijo">Prefijo del número de OC</label>
        <input type="text" class="form-control em-pref${draft.prefijo !== orig.prefijo ? ' chg' : ''}" id="f-prefijo" data-k="prefijo" maxlength="2" value="${esc(draft.prefijo)}" placeholder="VC" autocomplete="off">
        <div class="em-help" id="h-prefijo"></div></div>`}
      ${campo(FORM[1])}
      <div class="em-fld"><label for="f-iva">Condición frente al IVA</label>
        <select class="form-control${draft.iva !== orig.iva ? ' chg' : ''}" id="f-iva" data-k="iva">${ivaOps}</select></div>
      ${FORM.slice(2).map(f => (f[0] === 'ingBruto' ? iibb : '') + campo(f)).join('')}
    </div></div>`;

  const der = `<div class="em-card"><div class="em-sec-h"><div><b>Logo</b><small>Arriba a la izquierda de la OC. Sin logo, va la razón social.</small></div></div>
      <label class="em-logo${logoNew !== undefined ? ' chg' : ''}" for="em-logo-file" title="Elegir imagen">${logo && logo.dataURL ? `<img src="${logo.dataURL}" alt="Logo">` : 'Tocá para elegir una imagen (PNG o JPG)'}</label>
      <div class="em-logo-bar"><span class="s">Mejor PNG con fondo transparente y apaisado. Si trae fondo, se puede quitar acá.</span>
        ${propio ? `<button type="button" class="foc-btn foc-btn--clear" id="em-logo-quitar">${icSvg('trash')}${v ? 'Volver al de siempre' : 'Quitar'}</button>` : ''}</div><div class="em-aviso hidden" id="em-logo-aviso" role="status"></div></div>
    <div class="em-card"><div class="em-sec-h"><div><b>Numeración</b></div></div>
      <div class="em-kv"><span>Próximo número</span><b id="em-prox">${esc(proximoNumero())}</b></div>
      <div class="em-acc"><button type="button" class="foc-btn foc-btn--edit" id="em-vista">${icSvg('eye')}Ver cómo sale la OC</button></div></div>
    <div class="em-card"><div class="em-sec-h"><div><b>Quién emite para esta empresa</b></div></div>${quienesHtml()}
      ${v || selId === NUEVA ? '' : `<div class="em-acc">${draft.inactiva
        ? `<button type="button" class="foc-btn foc-btn--gen" id="em-baja">${icSvg('power')}Volver a darla de alta</button>`
        : `<button type="button" class="foc-btn foc-btn--del" id="em-baja">${icSvg('power')}Dar de baja</button>`}</div>
        <div class="em-nota">${draft.inactiva ? 'De baja: no se ofrece al cargar una OC. Las OC que ya emitió no cambian.' : 'Dada de baja deja de ofrecerse al cargar una OC; las que ya emitió no cambian.'}</div>`}</div>`;

  cont.innerHTML = `<div class="em-cols"><div>${izq}</div><div>${der}</div></div>`;
  pintarAyudas();
  pintarBarra();
  revisarLogo();
}

// El logo de VIMECO de siempre (js/logoBase64.js), para «Volver al de siempre».
function logoVimecoFijo() { return typeof LOGO_BASE64 !== 'undefined' ? LOGO_BASE64 : ''; }

// El logo que va a quedar: el elegido recién, o el guardado. Quitado, VIMECO vuelve al de siempre.
function logoMostrado() {
  if (logoNew === undefined) return logoDeEmpresa(selId);
  if (logoNew) return logoNew;
  return esVimeco() ? { dataURL: logoVimecoFijo(), w: 400, h: 82 } : null;
}

function pintarAyudas() {
  const hc = $('h-cuit');
  if (hc) {
    const ok = cuitValido(draft.cuit);
    hc.className = 'em-help' + (ok === true ? ' ok' : ok === false ? ' bad' : '');
    hc.textContent = ok === true ? 'CUIT válido' : ok === false ? 'El dígito verificador no coincide' : '';
  }
  const hp = $('h-prefijo');
  if (hp) {
    const err = errorPrefijo(draft.prefijo);
    const usados = contador[selId] || 0;
    hp.className = 'em-help' + (err ? ' bad' : '');
    hp.textContent = err || (usados && draft.prefijo !== orig.prefijo
      ? `Ya emitió ${usados} OC con ${orig.prefijo}: las nuevas salen con ${draft.prefijo}.` : '');
  }
  if ($('em-prox')) $('em-prox').textContent = proximoNumero();
}

function pintarBarra() {
  const n = cambios();
  $('em-savebar').classList.toggle('hidden', !n);
  $('em-save-txt').textContent = n === 1 ? '1 cambio sin guardar' : `${n} cambios sin guardar`;
}

// ---- Abrir ----
async function abrir(id) {
  if (cambios() && !(await descartar())) return;
  selId = id;
  const e = id === NUEVA ? null : empresasTodas().find(x => x.id === id);
  orig = estadoDe(e);
  // VIMECO: el formulario muestra lo guardado encima de lo de siempre; vacío = lo de siempre.
  if (id === 'vimeco') EMPRESA_CAMPOS.forEach(k => { if (k !== 'ingBrutoReg' && orig[k] === EMPRESA_VIMECO[k]) orig[k] = ''; });
  draft = { ...orig };
  logoNew = undefined;
  renderTabs();
  renderFicha();
  if (id !== NUEVA && id !== 'vimeco' && contador[id] == null) {
    leerContadorEmpresa(id).then(n => { contador[id] = n; if (selId === id) pintarAyudas(); }).catch(() => {});
  }
}

function descartar() {
  return showConfirm('Cambios sin guardar', 'Hay cambios que no se guardaron. ¿Descartarlos?',
    { boton: 'Descartar', tono: 'warn', icono: 'undo', cancelar: 'Seguir editando' });
}

// ---- Logo ----
function leerLogo(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('La imagen no se pudo abrir.'));
      img.onload = () => {
        // A 600 px de ancho como mucho: en la OC ocupa 45 mm y en la base pesa poco.
        const k = Math.min(1, 600 / img.naturalWidth);
        const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const png = file.type === 'image/png';
        const ctx = c.getContext('2d');
        if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
        ctx.drawImage(img, 0, 0, w, h);
        // Llega recortado al dibujo: el margen de sobra lo achica en la OC.
        const r = recortarMargen(c);
        resolve({ dataURL: r.toDataURL(png ? 'image/png' : 'image/jpeg', 0.9), w: r.width, h: r.height });
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

// ---- Fondo y margen del logo (traído de Leva, js/empresa-config.js) ----
// El logo va sobre el gris del encabezado de la OC: con fondo propio (un JPG, o
// un PNG sin transparencia) queda un recuadro blanco encima. Se avisa y se
// ofrece quitarlo; el margen de sobra se recorta para que el dibujo no quede chico.

function cargarImagen(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('El archivo no es una imagen válida.'));
    img.src = src;
  });
}

// Color del borde de la imagen (píxeles RGBA `d`, de w×h): si casi todo es
// opaco, el logo trae fondo y se devuelve su color promedio; si no, null.
function colorDelBorde(d, w, h) {
  let total = 0, opacos = 0, r = 0, gr = 0, b = 0;
  const ver = (x, y) => {
    const i = (y * w + x) * 4;
    total++;
    if (d[i + 3] >= 250) { opacos++; r += d[i]; gr += d[i + 1]; b += d[i + 2]; }
  };
  for (let x = 0; x < w; x++) { ver(x, 0); ver(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { ver(0, y); ver(w - 1, y); }
  if (opacos / total < 0.85) return null;
  return [r / opacos, gr / opacos, b / opacos];
}

function lienzo(img, w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(img, 0, 0, w, h);
  return cv;
}

// null (transparente) o { rgb, claro }.
async function analizarFondo(dataURL) {
  const img = await cargarImagen(dataURL);
  const esc = Math.min(1, 200 / img.naturalWidth);
  const w = Math.max(1, Math.round(img.naturalWidth * esc));
  const h = Math.max(1, Math.round(img.naturalHeight * esc));
  const d = lienzo(img, w, h).getContext('2d').getImageData(0, 0, w, h).data;
  const rgb = colorDelBorde(d, w, h);
  if (!rgb) return null;
  const luz = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return { rgb, claro: luz > 225 };
}

// Recorta al dibujo, con un respiro del 3%. Devuelve otro canvas, o el mismo si casi no había margen.
function recortarMargen(cv) {
  const w = cv.width, h = cv.height;
  const d = cv.getContext('2d').getImageData(0, 0, w, h).data;
  const fondo = colorDelBorde(d, w, h);
  const esDibujo = i => d[i + 3] > 24 &&
    (!fondo || Math.hypot(d[i] - fondo[0], d[i + 1] - fondo[1], d[i + 2] - fondo[2]) > 40);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!esDibujo((y * w + x) * 4)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return cv;
  const m = Math.round(Math.max(x1 - x0, y1 - y0) * 0.03);
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
  x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m);
  const nw = x1 - x0 + 1, nh = y1 - y0 + 1;
  if (nw >= w * 0.95 && nh >= h * 0.95) return cv;
  const out = document.createElement('canvas');
  out.width = nw; out.height = nh;
  out.getContext('2d').drawImage(cv, x0, y0, nw, nh, 0, 0, nw, nh);
  return out;
}

async function recortarLogo(logo) {
  const img = await cargarImagen(logo.dataURL);
  const cv = lienzo(img, img.naturalWidth, img.naturalHeight);
  const out = recortarMargen(cv);
  if (out === cv) return null;
  return { dataURL: out.toDataURL('image/png'), w: out.width, h: out.height };
}

// Vuelve transparente el fondo que toca los bordes (relleno por inundación desde
// el borde): no se come el blanco de adentro del dibujo (letras, íconos). Los
// píxeles de transición quedan semitransparentes para no dejar un serrucho.
async function quitarFondo(dataURL, rgb) {
  const img = await cargarImagen(dataURL);
  const w = img.naturalWidth, h = img.naturalHeight;
  const cv = lienzo(img, w, h);
  const g = cv.getContext('2d');
  const datos = g.getImageData(0, 0, w, h);
  const d = datos.data;
  const DURO = 24, SUAVE = 60;   // distancia de color: hasta DURO se borra; hasta SUAVE se atenúa
  const dist = i => Math.hypot(d[i] - rgb[0], d[i + 1] - rgb[1], d[i + 2] - rgb[2]);
  const visto = new Uint8Array(w * h);
  const cola = new Int32Array(w * h);
  let ini = 0, fin = 0;
  const sembrar = p => { if (!visto[p] && dist(p * 4) <= SUAVE) { visto[p] = 1; cola[fin++] = p; } };
  for (let x = 0; x < w; x++) { sembrar(x); sembrar((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { sembrar(y * w); sembrar(y * w + w - 1); }
  while (ini < fin) {
    const p = cola[ini++], i = p * 4, dd = dist(i);
    d[i + 3] = dd <= DURO ? 0 : Math.round(d[i + 3] * (dd - DURO) / (SUAVE - DURO));
    if (dd > DURO) continue;
    const x = p % w, y = (p - x) / w;
    if (x > 0) sembrar(p - 1);
    if (x < w - 1) sembrar(p + 1);
    if (y > 0) sembrar(p - w);
    if (y < h - 1) sembrar(p + w);
  }
  g.putImageData(datos, 0, 0);
  const out = recortarMargen(cv);
  return { dataURL: out.toDataURL('image/png'), w: out.width, h: out.height };
}

// Revisa el logo que se ve en la ficha y, si hace falta, ofrece arreglarlo.
let fondoLogo = null;
let revisionN = 0;
async function revisarLogo() {
  const n = ++revisionN;
  const aviso = $('em-logo-aviso');
  if (!aviso) return;
  aviso.classList.add('hidden');
  fondoLogo = null;
  const logo = logoMostrado();
  if (!logo || !logo.dataURL || logo.dataURL === logoVimecoFijo()) return;
  let fondo = null, recorte = null;
  try { [fondo, recorte] = await Promise.all([analizarFondo(logo.dataURL), recortarLogo(logo)]); } catch (_) { return; }
  if (n !== revisionN || (!fondo && !recorte)) return;
  fondoLogo = fondo;
  aviso.innerHTML = fondo
    ? `${icSvg('alert')}<div><b>El logo tiene fondo ${fondo.claro ? 'blanco' : 'de color'}.</b> En la OC queda un recuadro sobre el gris del encabezado.
        <div class="em-acc"><button type="button" class="foc-btn foc-btn--gen" id="em-logo-fondo">${icSvg('sparkles')}Quitar el fondo</button></div></div>`
    : `${icSvg('alert')}<div><b>El logo tiene mucho margen alrededor.</b> En la OC se ve más chico de lo que podría.
        <div class="em-acc"><button type="button" class="foc-btn foc-btn--gen" id="em-logo-margen">${icSvg('maximize')}Recortar el margen</button></div></div>`;
  aviso.classList.remove('hidden');
}

// ---- Vista previa del PDF con lo que está en el formulario ----
function vistaPrevia() {
  const datos = { id: '__vista' };
  EMPRESA_CAMPOS.forEach(k => { datos[k] = draft[k].trim() || (esVimeco() ? EMPRESA_VIMECO[k] : ''); });
  if (!datos.nombre) datos.nombre = 'Sin razón social';
  const logo = logoMostrado();
  const nro = esVimeco() ? '0001-00002061' : formatNroEmpresa({ prefijo: draft.prefijo || 'XX' }, '0001', (contador[selId] || 0) + 1);
  const data = {
    nroOC: nro, fecha: new Date().toLocaleDateString('es-AR'), moneda: 'ARS', ejecutor: 'Ejemplo', empresa: datos,
    _noValida: { titulo: 'EJEMPLO — NO VÁLIDA', pie: 'EJEMPLO' },
    proveedor: { nombre: 'Proveedor de ejemplo S.R.L.', cuit: '30-00000000-0', nombre_contacto: '—', domicilio: '—', iva: 'Resp. Inscripto',
      telefonos: '—', ref: '—', ubicacion: 'Obra de ejemplo', pago: '30 días', plazo: 'Inmediato', lugar: '—' },
    items: [{ desc: 'Artículo de ejemplo', unidad: 'u', cant: 10, unitario: 1000, total: 10000 }],
    observaciones: '', impuestos: [{ nombre: 'Gravado', monto: 10000 }, { nombre: 'IVA 21%', monto: 2100 }, { nombre: 'TOTAL', monto: 12100 }],
    totalLetras: 'DOCE MIL CIEN CON 00/100'
  };
  const original = window.logoDeEmpresa;
  window.logoDeEmpresa = id => id === '__vista' ? logo : original(id);
  try {
    window.open(URL.createObjectURL(generateOCBlob(data)), '_blank');
  } catch (e) {
    showToast('No se pudo armar la vista previa: ' + e.message, 'error');
  } finally {
    window.logoDeEmpresa = original;
  }
}

// ---- Guardar ----
function idNuevo(prefijo) {
  const base = prefijo.toLowerCase();
  const ids = new Set(empresasTodas().map(e => e.id));
  let id = base, i = 2;
  while (ids.has(id) || id === 'vimeco') id = base + (i++);
  return id;
}

async function guardar() {
  if (!cambios()) return;
  const d = {};
  Object.keys(draft).forEach(k => { d[k] = typeof draft[k] === 'string' ? draft[k].trim() : draft[k]; });
  if (!esVimeco()) {
    if (!d.nombre) { showToast('Falta la razón social.', 'error'); $('f-nombre').focus(); return; }
    const err = errorPrefijo(d.prefijo);
    if (err) { showToast('Prefijo: ' + err, 'error'); $('f-prefijo').focus(); return; }
  }
  if (d.cuit && cuitValido(d.cuit) === false &&
      !(await showConfirm('CUIT con verificador mal', `El CUIT ${d.cuit} no pasa la cuenta del dígito verificador. ¿Guardarlo igual?`,
        { boton: 'Guardar igual', tono: 'warn', icono: 'alert', cancelar: 'Revisarlo' }))) return;

  const id = selId === NUEVA ? idNuevo(d.prefijo) : selId;
  const datos = {};
  EMPRESA_CAMPOS.forEach(k => { if (d[k]) datos[k] = d[k]; });
  if (!esVimeco()) { datos.prefijo = d.prefijo; if (d.inactiva) datos.inactiva = true; }

  const btn = $('em-save');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    if (logoNew !== undefined) await guardarLogoEmpresa(id, logoNew);
    await guardarEmpresa(id, Object.keys(datos).length ? datos : null);
    showToast(selId === NUEVA ? 'Empresa agregada.' : 'Cambios guardados.');
    orig = null; draft = null; logoNew = undefined;
    await abrir(id);
  } catch (e) {
    showToast(/HTTP 40[13]/.test(e.message)
      ? 'La base no deja guardar en /empresas: falta sumar la regla en Firebase.'
      : 'No se pudo guardar. Revisá la conexión y probá de nuevo.', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = icSvg('checkSm') + 'Guardar';
  }
}

// ---- Arranque ----
document.addEventListener('DOMContentLoaded', async () => {
  const code = sessionStorage.getItem('responsable_code') || localStorage.getItem('responsable_code');
  const name = sessionStorage.getItem('responsable_name') || localStorage.getItem('responsable_name');
  if (!code || !name || code !== '0000') { window.location.href = 'index.html'; return; }
  sessionStorage.setItem('responsable_code', code);
  sessionStorage.setItem('responsable_name', name);
  $('hdr-name').textContent = name;

  window.vimecoCambiosSinGuardar = () => cambios() > 0;
  $('btn-back').addEventListener('click', async () => {
    if (cambios() && !(await descartar())) return;
    window.location.href = 'administracion.html';
  });
  window.addEventListener('beforeunload', e => { if (cambios()) e.preventDefault(); });

  $('em-save').innerHTML = icSvg('checkSm') + 'Guardar';
  $('em-save').addEventListener('click', guardar);
  $('em-undo').addEventListener('click', () => { draft = { ...orig }; logoNew = undefined; renderFicha(); });
  $('btn-add').addEventListener('click', () => abrir(NUEVA));
  $('em-tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-id]');
    if (b && b.dataset.id !== selId) abrir(b.dataset.id);
  });

  const ficha = $('em-ficha');
  ficha.addEventListener('input', e => {
    const k = e.target.dataset.k;
    if (!k) return;
    if (k === 'prefijo') e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '');
    draft[k] = e.target.value;
    e.target.classList.toggle('chg', draft[k] !== orig[k]);
    pintarAyudas();
    pintarBarra();
  });
  ficha.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'em-vista') vistaPrevia();
    if (b.id === 'em-logo-quitar') { logoNew = null; renderFicha(); }
    if (b.id === 'em-logo-fondo' && fondoLogo) {
      b.disabled = true;
      try { logoNew = await quitarFondo(logoMostrado().dataURL, fondoLogo.rgb); renderFicha(); }
      catch (err) { showToast('No se pudo quitar el fondo: ' + err.message, 'error'); b.disabled = false; }
    }
    if (b.id === 'em-logo-margen') {
      const r = await recortarLogo(logoMostrado()).catch(() => null);
      if (r) { logoNew = r; renderFicha(); }
    }
    if (b.id === 'em-baja') { draft.inactiva = !draft.inactiva; renderFicha(); }
  });
  $('em-logo-file').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { logoNew = await leerLogo(f); renderFicha(); }
    catch (err) { showToast(err.message, 'error'); }
  });

  await cargarEmpresas();
  try { usuarios = await getAllUsuarios(); } catch (_) { usuarios = []; }
  const pedida = new URLSearchParams(location.search).get('e');
  abrir(empresasTodas().some(x => x.id === pedida) ? pedida : 'vimeco');
});
