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

// Los campos del formulario: [campo, etiqueta, placeholder, ancho completo]
const FORM = [
  ['nombre',          'Razón social',                 'Ej: Consorcio de Cooperación … ', true],
  ['cuit',            'CUIT',                         '30-12345678-9'],
  ['inicioActividad', 'Inicio de actividad',          'dd/mm/aa'],
  ['ingBruto',        'Ingresos Brutos (Conv. Mult.)','000-000000-0'],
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
      ${FORM.slice(2).map(campo).join('')}
    </div></div>`;

  const der = `<div class="em-card"><div class="em-sec-h"><div><b>Logo</b><small>Arriba a la izquierda de la OC. Sin logo, va la razón social.</small></div></div>
      <label class="em-logo${logoNew !== undefined ? ' chg' : ''}" for="em-logo-file" title="Elegir imagen">${logo && logo.dataURL ? `<img src="${logo.dataURL}" alt="Logo">` : 'Tocá para elegir una imagen (PNG o JPG)'}</label>
      <div class="em-logo-bar"><span class="s">Mejor PNG con fondo transparente y apaisado.</span>
        ${propio ? `<button type="button" class="foc-btn foc-btn--clear" id="em-logo-quitar">${icSvg('trash')}${v ? 'Volver al de siempre' : 'Quitar'}</button>` : ''}</div></div>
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
  if (id === 'vimeco') EMPRESA_CAMPOS.forEach(k => { if (orig[k] === EMPRESA_VIMECO[k]) orig[k] = ''; });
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
        resolve({ dataURL: c.toDataURL(png ? 'image/png' : 'image/jpeg', 0.9), w, h });
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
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
