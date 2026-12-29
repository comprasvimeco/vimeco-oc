/* ===================================================
   VIMECO OC — Reportes (tablero de una sola página, traído de Leva)
   reportes.js

   Una sola pantalla: arriba lo macro, abajo lo micro, que se despliega.

     Cabecera    título, obra elegida, período (6 / 12 meses / Todo) y PDF
     Tarjeta     comprado, presupuesto usado y la curva por mes   reportesResumen.js
     Resumen     los últimos 30 días y «Para mirar»               reportesResumen.js
     Obras       una fila por obra, se abre una por vez           reportesObras.js
     Detalle     buscador y secciones: proveedores, precios…      reportesDetalle.js

   Acá: los datos, los formatos, el estado (EX), los clicks, la ficha de la OC y
   el PDF del período.

   - Elegir una obra filtra TODA la pantalla: lo dicen la franja de su color, el
     título y la curva. Va en la URL (?obra=NOMBRE), así «Atrás» la saca.
   - Tocar un mes de la curva enfoca ese mes, sin cambiar el período.
   - Los filtros de proveedor, responsable y equipo son sólo de la lista de OC.
   - Con menos de tres meses de historia la curva va por semana, y no se ofrecen
     períodos que darían lo mismo.
   - Totales en pesos al dólar oficial de la fecha de cada OC (el que guardó la
     OC; si no guardó, el de hoy). Cada OC de la lista, en su moneda.
   - Sólo compras firmes (emitidas y autorizadas) desde que existe el respaldo
     en Drive, sin las OC de prueba.

   Lo operativo (OC duplicadas, obras con otro nombre, borrar una OC) está en
   Novedades: js/novedadesDatos.js.
   =================================================== */

let ALL_RAW = [];   // todo /historial (la comparación de precios de la ficha)
let FIRMES  = [];   // lo que cuenta: compras firmes con respaldo, sin las de prueba; la más nueva primero
let PATENTES = {};  // código de equipo → patente (de la ficha del equipo)
let remitosPorOC = {};

const $ = id => document.getElementById(id);
const DIA = 864e5;
const MESES_LG = ['enero','febrero','marzo','abril','mayo','junio','julio',
                  'agosto','septiembre','octubre','noviembre','diciembre'];
const VER_PASO = 10;       // OC de la lista por tanda
const COLORES_OBRA = 8;    // --s1…--s8 en reportes.html, validados contra daltonismo

const EX = {
  per: 6, mes: null,                          // meses del período (0 = todo) y el mes enfocado
  obra: null,                                 // filtra toda la pantalla (clave de obraKey) o null
  prov: null, resp: null, equipo: null,       // filtros de la lista de OC
  q: '', orden: 'fecha', dir: -1, ver: VER_PASO,
  resumen: false, abierta: null, sec: null, fila: null, menu: null,   // lo desplegado: de a uno
  asignar: null, todos: {},                   // «Asignar rubro» abierto y las listas completas
};
let PRIMERA_OC = null;     // timestamp de la primera compra firme
let PROV_KEY = () => '—';  // oc → su proveedor (las variantes de un mismo CUIT van juntas)

// ---- Formato ----
function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
const nf = (n, d = 0) => (Number(n) || 0).toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d });
function fmtFull(n, cur) { return (cur === 'USD' ? 'US$ ' : '$ ') + nf(Math.round(Number(n) || 0)); }
// Totales: millones con un decimal; lo chico, entero.
function money(n, cur) {
  if (cur === 'USD') return fmtFull(n, 'USD');
  const m = (Number(n) || 0) / 1e6;
  if (Math.abs(m) >= 1) return '$ ' + nf(m, Math.abs(m) >= 100 ? 0 : 1) + ' M';
  return fmtFull(n, 'ARS');
}
const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
const dd = n => String(n).padStart(2, '0');
const dm  = ts => { const d = new Date(ts); return dd(d.getDate()) + '/' + dd(d.getMonth() + 1); };
const dmy = ts => { const d = new Date(ts); return dm(ts) + '/' + d.getFullYear(); };
const isoDe = ts => { const d = new Date(ts); return d.getFullYear() + '-' + dd(d.getMonth() + 1) + '-' + dd(d.getDate()); };

// ---- Pesos ----
// Al oficial que guardó la OC al emitirse; las viejas sin cotización, al de hoy.
// null = no hay con qué convertir: esa OC queda fuera de los totales.
const _ars = new WeakMap();
function ars(oc) {
  if (_ars.has(oc)) return _ars.get(oc);
  const total = Number(oc.total) || 0;
  let v = total;
  if (oc.moneda === 'USD') {
    const snap = oc.cotizacion || (typeof getDolarCached === 'function' ? getDolarCached() : null);
    const r = snap?.oficial?.venta || snap?.oficial?.compra;
    v = r ? total * r : null;
  }
  _ars.set(oc, v);
  return v;
}
const sumARS = list => list.reduce((s, oc) => s + (ars(oc) || 0), 0);

// ---- Claves de agrupación ----
// Por el nombre de la obra en /obras: «Edificio  belgrano» y «Edificio Belgrano» son una.
const obraKey   = oc => oc.obra ? canonObra(oc.obra) : '—';
const obraLabel = k => k === '—' ? voc('Sin centro') : k;
const respKey   = oc => oc.responsable?.codigo || oc.responsable?.nombre || '—';
const respLabel = oc => oc.responsable?.nombre || '—';
function patenteDe(eq) { return (eq && (eq.patente || PATENTES[eq.codigo])) || ''; }
function equipoLabel(eq) {
  if (!eq || !eq.codigo) return '';
  const pat = patenteDe(eq);
  return eq.codigo + (pat ? ` (${pat})` : '') + (eq.tipo ? ' — ' + eq.tipo : '');
}

// Grupos de `list` por clave, del que más gastó al que menos.
function agrupar(list, keyFn, labelFn) {
  const m = new Map();
  list.forEach(oc => {
    const k = keyFn(oc);
    let g = m.get(k);
    if (!g) m.set(k, g = { key: k, label: labelFn(oc, k), total: 0, n: 0 });
    g.total += ars(oc) || 0;
    g.n++;
  });
  return [...m.values()].sort((a, b) => b.total - a.total);
}

const sinOCTxt = 'Sin compras en el período';
const ocs = n => `${n} OC`;
// La OC en su moneda, y en qué quedó en pesos si es en dólares.
const curOC = oc => oc.moneda === 'USD' ? 'USD' : 'ARS';

// ===================================================
//  Período
// ===================================================
function finHoy() { const h = new Date(); h.setHours(0, 0, 0, 0); return h.getTime() + DIA; }   // 0 h de mañana

// Los meses se cuentan corridos (año × 12 + mes): así se restan y se recorren sin fechas.
const mesDe  = ts => { const d = new Date(ts); return d.getFullYear() * 12 + d.getMonth(); };
const mesHoy = () => mesDe(Date.now());
const mesNom = k => MESES_LG[k % 12];
const mesAnio = k => `${mesNom(k)} de ${Math.floor(k / 12)}`;

// Los meses del período, desde la primera compra: no se dibuja lo que todavía no existía.
function meses() {
  const hoy = mesHoy(), ini = Math.max(mesDe(PRIMERA_OC), EX.per ? hoy - EX.per + 1 : 0);
  return Array.from({ length: hoy - ini + 1 }, (_, i) => ini + i);
}
function lapso() {
  if (EX.mes !== null) return mesHoy() - EX.mes > 11 ? mesAnio(EX.mes) : mesNom(EX.mes);
  const m = meses(), a = m[0], b = m[m.length - 1];
  if (a === b) return mesNom(a);
  return m.length > 12 ? `${mesAnio(a)} a ${mesAnio(b)}` : `${mesNom(a)} a ${mesNom(b)}`;
}
function lapsoCorto() {
  const c = k => mesNom(k).slice(0, 3) + (meses().length > 12 ? ' ' + String(Math.floor(k / 12)).slice(2) : '');
  if (EX.mes !== null) return c(EX.mes);
  const m = meses();
  return m.length < 2 ? c(m[0]) : `${c(m[0])} a ${c(m[m.length - 1])}`;
}
// Los períodos que se ofrecen: los que muestran algo distinto.
function periodos() {
  const n = mesHoy() - mesDe(PRIMERA_OC) + 1;
  return [[6, '6 meses'], [12, '12 meses'], [0, 'Todo']].filter(([k]) => k ? n > k : true);
}

const deObra = oc => EX.obra === null || obraKey(oc) === EX.obra;
function enPeriodo() {
  if (EX.mes !== null) return FIRMES.filter(oc => mesDe(oc.timestamp || 0) === EX.mes);
  const ini = meses()[0];
  return FIRMES.filter(oc => mesDe(oc.timestamp || 0) >= ini);
}

// ---- Colores de las obras ----
// Cada obra tiene el suyo en toda la pantalla: se reparten por orden de la primera compra, así
// una obra nueva no le cambia el color a las que ya estaban. Pasando los ocho vuelven a empezar.
let COLORES = new Map();
function asignarColores() {
  COLORES = new Map();
  [...FIRMES].reverse().forEach(oc => {
    const k = obraKey(oc);
    if (k !== '—' && !COLORES.has(k)) COLORES.set(k, `var(--s${COLORES.size % COLORES_OBRA + 1})`);
  });
}
const colorDe = k => COLORES.get(k) || 'var(--otros)';
// El mismo color, oscuro como para llevar letra blanca encima (--f1…--f8).
const colorFuerte = k => COLORES.has(k) ? COLORES.get(k).replace('--s', '--f') : 'var(--f0)';

// ===================================================
//  Piezas que se repiten
// ===================================================
const FLECHA = '<span class="rx-fl" aria-hidden="true"></span>';
const barra = (p, cls = '') => `<span class="rx-pista ${cls}"><i style="width:${Math.max(0, Math.min(p, 100)).toFixed(1)}%"></i></span>`;
const pctTxt = (v, t) => !t ? '0%' : v > 0 && v / t < .01 ? '<1%' : pct(v, t) + '%';
const artsTxt = (oc, terms = []) => {
  const items = oc.items || [], hits = terms.length ? itemsCoincidentes(oc, terms) : [];
  const it = hits[0] || items[0];
  return it ? resaltarTxt(it.desc, terms, esc) + (items.length > 1 ? ` y ${items.length - 1} más` : '') : '';
};

// Lo que se ve con la empresa sin ninguna OC.
function sinOCHtml() {
  return `<section class="rx-hoja rx-vac">
    <span class="rx-vac-i">${icSvg('file')}</span>
    <h2>Todavía no hay compras</h2>
    <p>Con la primera OC, acá vas a ver cuánto llevás, a quién le comprás y cuánto pagaste cada cosa.</p>
    <a class="rx-btn" href="app.html">Hacer la primera OC</a>
  </section>`;
}

// Curva suave que no se pasa de los valores (tangentes de Fritsch-Carlson). El último tramo va
// punteado: es el mes (o la semana) en curso, que todavía no terminó. X e Y en %.
function curvaSvg(X, Y, id) {
  const n = X.length - 1, p = X.map((x, i) => [x, 100 - Y[i]]);
  const d = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0]));
  const t = p.map((_, i) => i === 0 || i >= n - 1 || d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]));
  const f = v => v.toFixed(2);
  const tramo = i => {
    const h = (p[i][0] - p[i - 1][0]) / 3;
    return `C${f(p[i - 1][0] + h)} ${f(p[i - 1][1] + t[i - 1] * h)} ${f(p[i][0] - h)} ${f(p[i][1] - t[i] * h)} ${f(p[i][0])} ${f(p[i][1])}`;
  };
  let l = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 1; i < n; i++) l += tramo(i);
  return `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="a"/><stop offset="1" class="b"/></linearGradient></defs>
    <path class="gu" d="M0 100H100M0 50H100M0 0H100"/>
    ${n > 1 ? `<path class="ar" style="fill:url(#${id})" d="${l}V100H${f(p[0][0])}Z"/><path d="${l}"/>` : ''}
    ${n > 0 ? `<path class="pu" d="M${f(p[n - 1][0])} ${f(p[n - 1][1])}${tramo(n)}"/>` : ''}</svg>`;
}

// La curva con sus rótulos. `cortes`: [{ x, lab, v, k? }]; con `k` (un mes) cada punto se toca.
function curvaHtml(cortes, id, mini) {
  const n = cortes.length, mx = Math.max(...cortes.map(c => c.v), 1), miles = mx < 1e6;
  const num = v => !v ? '0' : miles ? nf(v / 1e3) : nf(v / 1e6, v >= 1e9 ? 0 : 1);
  const Y = cortes.map(c => c.v / mx * 100), X = cortes.map((_, i) => (i + .5) / n * 100);
  // Con muchos cortes los rótulos se pisan: se muestra uno cada tantos, contando desde el último.
  const cada = max => Math.ceil(n / max), salta = (i, max) => (n - 1 - i) % cada(max) !== 0;
  return `<div class="rx-cols${mini ? ' mini' : ''}${EX.mes !== null && !mini ? ' hay' : ''}">${curvaSvg(X, Y, id)}${cortes.map((c, i) => {
    const on = !mini && c.k !== undefined && EX.mes === c.k;
    const cls = `${!on && salta(i, mini ? 12 : 16) ? ' no-pc' : ''}${!on && salta(i, mini ? 7 : 8) ? ' no-tel' : ''}`;
    const dentro = `<span class="z"><span class="pt" style="bottom:${Y[i].toFixed(1)}%"></span><span class="v" style="bottom:${Y[i].toFixed(1)}%">${num(c.v)}</span></span><span class="x">${esc(c.x)}</span>`;
    return !mini && c.k !== undefined
      ? `<button type="button" class="m${cls}" data-mes="${c.k}" aria-pressed="${on}" aria-label="${esc(c.lab)}: ${esc(money(c.v))}">${dentro}</button>`
      : `<span class="m${cls}" title="${esc(c.lab)}: ${esc(money(c.v))}">${dentro}</span>`;
  }).join('')}</div>`;
}
const unidadCurva = cortes => Math.max(...cortes.map(c => c.v), 1) < 1e6 ? 'en miles' : 'en millones';

// Los cortes de la curva: por mes o, con menos de tres meses de historia, por semana.
function cortesDe(list, ms) {
  if (ms.length >= 3) {
    const conAnio = ms.length > 12;
    return ms.map(k => ({ k, x: mesNom(k).slice(0, 3) + (conAnio ? ' ' + String(Math.floor(k / 12)).slice(2) : ''), lab: mesAnio(k),
      v: sumARS(list.filter(oc => mesDe(oc.timestamp || 0) === k)) }));
  }
  const d = new Date(list.length ? Math.min(...list.map(oc => oc.timestamp || Infinity)) : Date.now()), out = [];
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (d.getDay() + 6) % 7);   // el lunes
  for (let a = d; a.getTime() < finHoy();) {
    const sig = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 7), ini = a.getTime(), fin = sig.getTime();
    out.push({ x: dm(ini), lab: `semana del ${a.getDate()} de ${mesNom(a.getMonth())}`,
      v: sumARS(list.filter(oc => (oc.timestamp || 0) >= ini && (oc.timestamp || 0) < fin)) });
    a = sig;
  }
  return out;
}

// ===================================================
//  Pintar
// ===================================================
// La estructura se arma una vez: el buscador no se vuelve a crear, así no pierde el foco.
function armarPantalla() {
  $('rx-app').innerHTML = `
    <div id="rx-franja" aria-live="polite"></div>
    <div class="rx-cab"><div><h1 id="rx-h1"></h1><p class="rx-s" id="rx-sub"></p></div>
      <div class="rx-sel" id="rx-sa"></div><div class="rx-per" id="rx-per" role="group" aria-label="Período"></div></div>
    <section class="rx-hoja rx-macro" id="rx-macro" aria-label="Comprado"></section>
    <section class="rx-hoja rx-res" id="rx-res" aria-label="Resumen"></section>
    <div class="rx-tit"><h2 id="rx-to"></h2><span class="rx-s" id="rx-on"></span></div>
    <section class="rx-hoja" id="rx-obras" aria-label="${esc(voc('Centro.p'))}"></section>
    <div class="rx-tit" id="rx-td"><h2>Detalle</h2><span class="rx-dp" id="rx-dp"></span></div>
    <div class="rx-ctl2"><label class="rx-lupa">${icSvg('search')}<input id="rx-q" type="search" autocomplete="off"
      placeholder="${esc(`Artículo, proveedor, ${voc('centro')}, responsable o N° de OC`)}" aria-label="Buscar en el detalle"></label>
      <div class="rx-sel" id="rx-so"></div></div>
    <section class="rx-hoja" id="rx-det" aria-label="Detalle"></section>
    <p class="rx-s rx-pie-n">Totales en pesos, al dólar oficial de la fecha de cada OC. Sólo OC emitidas y autorizadas.</p>`;
}

function pintar() {
  if (!FIRMES.length) { $('rx-app').innerHTML = sinOCHtml(); return; }
  if (!$('rx-macro')) armarPantalla();
  pintarCabecera();
  pintarMacro();
  pintarResumen();
  pintarObras();
  pintarDetalle();
}

function pintarCabecera() {
  const O = EX.obra, nom = O === null ? '' : obraLabel(O), h = new Date();
  $('rx-h1').textContent = O === null ? 'Compras de la empresa' : `Compras de ${nom}`;
  $('rx-sub').textContent = `Al ${h.getDate()} de ${MESES_LG[h.getMonth()]} de ${h.getFullYear()}`;
  $('rx-franja').innerHTML = O === null ? '' : `<div class="rx-fj" style="--c:${colorFuerte(O)}"><span>Estás viendo sólo <b>${esc(nom)}</b></span>
    <button type="button" data-so="">Ver toda la empresa</button></div>`;
  const ps = periodos();
  $('rx-per').innerHTML = (ps.length > 1 ? `<div class="grp">${ps.map(([k, n]) =>
    `<button type="button" data-per="${k}" aria-pressed="${EX.per === k}">${n}</button>`).join('')}</div>` : '') +
    '<button type="button" class="rx-lk" id="rx-pdf" title="Descargar en PDF lo que se ve">Descargar PDF</button>';

  const go = new Map(agrupar(enPeriodo(), obraKey, () => '').map(g => [g.key, g.total]));
  const lista = MOD.filter(a => a.o.activa || a.ocs.length).sort((a, b) => (go.get(b.k) || 0) - (go.get(a.k) || 0) || a.n.localeCompare(b.n));
  const todas = voc('Todos los centros');
  ['rx-sa', 'rx-so'].forEach(id => {
    $(id).hidden = lista.length < 2 && O === null;   // con una sola obra no hay qué elegir
    $(id).innerHTML = `<button type="button" class="bt${O === null ? '' : ' on'}" data-menu="${id}" aria-haspopup="true" aria-expanded="${EX.menu === id}">
        ${O === null ? '' : `<span class="ba4" style="--c:${colorDe(O)}"></span>`}<span class="n1">${esc(O === null ? todas : nom)}</span>${FLECHA}</button>
      ${EX.menu === id ? `<div class="mn"><button type="button" data-so="" aria-pressed="${O === null}"><b>${esc(todas)}</b></button>${lista.map(a =>
        `<button type="button" data-so="${esc(a.k)}" aria-pressed="${O === a.k}"><span class="ba4" style="--c:${colorDe(a.k)}"></span><span>${esc(a.n)}</span><span class="rx-s">${
          go.has(a.k) ? esc(money(go.get(a.k))) : 'sin compras'}</span></button>`).join('')}</div>` : ''}`;
  });
}

// ===================================================
//  Ficha de la OC (la de Novedades y Historial)
// ===================================================
function abrirFicha(nro) {
  const oc = FIRMES.find(o => o.nroOC === nro);
  if (!oc) return;
  cerrarFicha();
  const modal = $('modal-preview');
  const token = String(Math.random());
  modal.dataset.token = token;
  const vigente = () => modal.dataset.token === token;

  const data  = ocDataFromRecord(oc);
  const facts = facturasDeOC(oc);
  const rems  = remitosPorOC[oc.nroOC] || [];
  const pill  = (tipo, n, txt) => n
    ? `<button class="hist-doc hist-doc--${tipo}" data-doc="${tipo}" aria-expanded="false">${icSvg(tipo === 'fact' ? 'file' : 'truck')}${esc(txt)}${
        n > 1 ? icSvg('chevron', 'hist-doc-chev') : ''}</button>`
    : '';
  const resp = oc.responsable?.nombre ? `<span class="foc-chip">${esc(oc.responsable.nombre)}</span>` : '';
  const cmp  = checkOCHistorial(data, ALL_RAW, oc.timestamp);
  // En dólares: cuánto cuenta en los totales del reporte.
  const v = ars(oc);
  const conv = oc.moneda === 'USD'
    ? `<div class="foc-info">${v != null
        ? `En los totales de Reportes cuenta como <b>${esc(fmtFull(v, 'ARS'))}</b>, al dólar oficial ${oc.cotizacion ? 'de la fecha de la OC' : 'de hoy (la OC no guardó cotización)'}.`
        : 'No hay cotización para pasarla a pesos: queda fuera de los totales.'}</div>`
    : '';

  pintarFichaOC(data,
    estadoChipFicha(oc) + resp
      + pill('fact', facts.length, facts.length > 1 ? `Facturas · ${facts.length}` : 'Factura')
      + pill('rem',  rems.length,  rems.length  > 1 ? `Remitos · ${rems.length}` : `Remito ${rems[0]?.nro || ''}`),
    conv + `<div id="foc-docs">${docsListasHtml(facts, rems)}</div>` + fichaInfoHtml(cmp.info) + comparacionHtml(cmp.cambios));
  bindDocsOC(modal, oc, facts, rems, { encima: true });

  // Drive: sólo si la OC ya tiene su carpeta registrada. El PDF se arma en el momento.
  const url = driveUrlOf(oc);
  const drv = $('preview-drive');
  drv.classList.toggle('hidden', !url);
  if (url) drv.href = url; else drv.removeAttribute('href');
  $('preview-nodrive').classList.toggle('hidden', !!url);
  const pdf = $('preview-pdf');
  pdf.removeAttribute('href');
  pdf.setAttribute('aria-disabled', 'true');
  modal.classList.remove('hidden');
  ocDataParaPdf(oc).then(d => {
    if (!vigente()) return;
    const blobUrl = URL.createObjectURL(generateOCBlob(d));
    modal.dataset.blobUrl = blobUrl;
    pdf.href = blobUrl;
    pdf.removeAttribute('aria-disabled');
  }).catch(e => {
    if (vigente()) toast('No se pudo generar el PDF.', 'error');
    console.error('ficha/pdf:', e);
  });
}

function cerrarFicha() {
  const modal = $('modal-preview');
  if (modal.dataset.blobUrl) { URL.revokeObjectURL(modal.dataset.blobUrl); delete modal.dataset.blobUrl; }
  delete modal.dataset.token;
  $('preview-body').innerHTML = '';
  modal.classList.add('hidden');
}

// ===================================================
//  PDF del período (js/resumenPDF.js): lo mismo que se ve
// ===================================================
function descargarPDF(btn) {
  btn.disabled = true;
  try {
    const l = enPeriodo().filter(deObra), filas = listaOC(), total = sumARS(l), M = macroDatos(), t30 = treintaDias();
    const nomObra = EX.obra === null ? '' : obraLabel(EX.obra);
    const notas = ['Sólo OC emitidas y autorizadas.'];
    if (nomObra) notas.push(`Sólo ${nomObra}.`);
    const fil = filtrosLista();
    if (fil.length) notas.push(`Listado filtrado por ${fil.map(f => f.n).join(', ')}.`);
    if (EX.q.trim()) notas.push(`Listado filtrado por «${EX.q.trim()}».`);
    if (filas.length !== l.length) notas.push(`El listado tiene ${filas.length} OC de ${l.length}; los totales son de todas.`);
    if (l.some(oc => oc.moneda === 'USD')) notas.push('Totales en pesos al dólar oficial de la fecha de cada OC; el importe de cada fila va en su moneda.');
    const noConv = l.filter(oc => ars(oc) == null).length;
    if (noConv) notas.push(`${noConv} OC en dólares sin cotización quedan fuera de los totales.`);

    const porK = new Map(MOD.map(a => [a.k, a]));
    const ahora = new Date(), lap = lapso();
    const data = {
      rango: [nomObra, lap[0].toUpperCase() + lap.slice(1), `al ${dmy(ahora.getTime())}`].filter(Boolean).join(' · '),
      archivo: [nomObra, lap].filter(Boolean).join(' '),
      totalStr: fmtFull(total, 'ARS'),
      totalLista: fmtFull(sumARS(filas), 'ARS'),
      generado: `${dmy(ahora.getTime())} ${dd(ahora.getHours())}:${dd(ahora.getMinutes())}`,
      notas,
      kpis: [
        { lbl: `Comprado de ${lap}`, val: money(total), sub: M.sub },
        { lbl: M.uso.t, val: M.uso.v, sub: M.uso.s },
        { lbl: 'Últimos 30 días', val: money(t30.a), sub: t30.poco || !t30.b ? '' : `${money(t30.b)} en los 30 anteriores` },
      ],
      curva: M.cortes.length > 1 ? { titulo: `${M.titulo}, ${unidadCurva(M.cortes)}`, miles: unidadCurva(M.cortes) === 'en miles', cortes: M.cortes.map(c => ({ x: c.x, v: c.v })) } : null,
      topObras: nomObra ? [] : agrupar(l, obraKey, (oc, k) => obraLabel(k)).slice(0, 8).map(g => {
        const a = porK.get(g.key), con = a && a.pres;
        return { label: g.label, val: money(g.total), pct: pct(g.total, total) + '%', uso: con ? a.gp + '%' : '', plazo: con && a.pl && a.pl.empezo ? Math.min(a.pl.p, 100) + '%' : '' };
      }),
      topProv: agrupar(l, PROV_KEY, oc => oc.proveedor?.nombre || 'Sin proveedor').slice(0, 8)
        .map(g => ({ label: g.label, val: money(g.total), pct: pct(g.total, total) + '%' })),
      ocs: filas.map(oc => ({
        fecha:       dm(oc.timestamp),
        nroOC:       oc.nroOC,
        proveedor:   oc.proveedor?.nombre || '—',
        obra:        obraLabel(obraKey(oc)),
        equipo:      equipoLabel(oc.equipo) || oc.rubro?.nombre || '—',
        responsable: respLabel(oc),
        importe:     fmtFull(oc.total, curOC(oc)),
      })),
    };

    const url = URL.createObjectURL(generateResumenBlob(data));
    const a = document.createElement('a');
    a.href = url;
    a.download = resumenFileName(data);
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    toast('No se pudo generar el PDF.', 'error');
    console.error('resumenPDF:', e);
  } finally {
    btn.disabled = false;
  }
}

// ===================================================
//  Obra elegida: con la URL y el botón Atrás
// ===================================================
function elegirObra(k, push = true) {
  Object.assign(EX, { obra: k, abierta: k, prov: null, resp: null, equipo: null, fila: null, menu: null, asignar: null, ver: VER_PASO });
  if (push) history.pushState({ obra: k }, '', location.pathname + (k === null ? '' : '?obra=' + encodeURIComponent(k)));
}

// ===================================================
//  Clicks
// ===================================================
// Todo se repinta. Para que lo tocado no se mueva ni pierda el foco, se busca el mismo botón
// (por sus data-*) y se lo deja donde estaba.
function firma(b) {
  const cont = b.closest('[id]');
  return (cont && cont !== b ? '#' + cont.id + ' ' : '') +
    [...b.attributes].filter(a => a.name.startsWith('data-')).map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
}
function repintar(b) {
  const y = b.getBoundingClientRect().top, sel = firma(b);
  pintar();
  const x = sel && $('rx-app').querySelector(sel);
  if (!x) return;
  window.scrollBy(0, x.getBoundingClientRect().top - y);
  x.focus({ preventScroll: true });
}
function irHasta(el) {
  if (!el) return;
  el.scrollIntoView({ block: 'start' });
  (el.matches('button') ? el : el.querySelector('button'))?.focus({ preventScroll: true });
}
const abrirSec = k => { EX.q = ''; EX.sec = k; pintar(); irHasta($('rx-s-' + k)); };

function onClick(e) {
  const b = e.target.closest('button');
  if (!b) { if (EX.menu) { EX.menu = null; pintarCabecera(); } return; }
  const d = b.dataset;
  if (d.menu) { EX.menu = EX.menu === d.menu ? null : d.menu; pintarCabecera(); $(d.menu).querySelector('.bt').focus({ preventScroll: true }); return; }
  if (d.so !== undefined) {
    const id = b.closest('.rx-sel')?.id, y = id && $(id).getBoundingClientRect().top;
    elegirObra(d.so === '' ? null : d.so);
    pintar();
    if (!id) { window.scrollTo(0, 0); return; }
    // El selector queda donde estaba, salvo que lo tape la franja.
    window.scrollBy(0, $(id).getBoundingClientRect().top - Math.max(y, id === 'rx-so' && EX.obra !== null ? altoFijo() : 0));
    $(id).querySelector('.bt').focus({ preventScroll: true });
    return;
  }
  EX.menu = null;
  if (b.id === 'rx-pdf') { descargarPDF(b); return; }
  if (d.oc)       { abrirFicha(d.oc); return; }
  if (d.precio)   { pintarModalPrecio(SUBAS[Number(d.precio)]); return; }
  if (d.pzArt)    { pintarModalPrecio(precioDeArticulo(d.pzArt, d.pzProv)); return; }
  if (d.rubro)    { pintarModalRubro(d.de, d.rubro); return; }
  if (d.pres)     { abrirPres(d.pres); return; }
  if (d.asignar)  { asignarRubro(b); return; }

  if (d.abre)     { abrirSec(d.abre); return; }
  if (d.ira !== undefined) {   // a su fila en la tabla de obras
    if (EX.obra !== null && EX.obra !== d.ira) elegirObra(null);
    EX.q = ''; EX.abierta = d.ira;
    pintar();
    irHasta([...document.querySelectorAll('[data-ob]')].find(x => x.dataset.ob === d.ira));
    return;
  }
  if (d.fo !== undefined || d.fp !== undefined || d.fr !== undefined || d.fe !== undefined) {   // a la lista de OC, filtrada
    if (d.fo !== undefined && EX.obra !== d.fo) elegirObra(d.fo);
    Object.assign(EX, { prov: d.fp ?? null, resp: d.fr ?? null, equipo: d.fe ?? null, ver: VER_PASO });
    abrirSec('ocs');
    return;
  }

  if (d.per)      { EX.per = Number(d.per); EX.mes = null; EX.ver = VER_PASO; }
  else if (d.mes) { const m = d.mes === 'x' ? null : Number(d.mes); EX.mes = EX.mes === m ? null : m; EX.ver = VER_PASO; }
  else if (d.res) EX.resumen = !EX.resumen;
  else if (d.ob !== undefined) EX.abierta = EX.abierta === d.ob ? null : d.ob;
  else if (d.sec) { EX.sec = EX.sec === d.sec ? null : d.sec; EX.fila = null; }
  else if (d.fila) EX.fila = EX.fila === d.fila ? null : d.fila;
  else if (d.todos) EX.todos[d.todos] = true;
  else if (d.asg) EX.asignar = d.asg;
  else if (d.quitar) { EX[d.quitar] = null; EX.ver = VER_PASO; }
  else if (d.mas) EX.ver += VER_PASO * 2;
  else if (d.orden) {
    EX.dir = EX.orden === d.orden ? -EX.dir : -1;
    EX.orden = d.orden; EX.ver = VER_PASO;
  }
  else if (d.siempre) { EX.per = 0; EX.mes = null; }
  else return;
  repintar(b);
}

// Lo que tapan arriba el encabezado y la franja.
const altoFijo = () => (document.querySelector('.app-header')?.offsetHeight || 0) + ($('rx-franja')?.offsetHeight || 0) + 8;

let _qT = null;   // la búsqueda se repinta al dejar de escribir

document.addEventListener('DOMContentLoaded', async () => {
  const code = sessionStorage.getItem('responsable_code') || localStorage.getItem('responsable_code');
  const name = sessionStorage.getItem('responsable_name') || localStorage.getItem('responsable_name');
  if (!code || !name) { window.location.href = 'index.html'; return; }
  sessionStorage.setItem('responsable_code', code);
  sessionStorage.setItem('responsable_name', name);
  $('hdr-name').textContent = name;
  $('btn-back').addEventListener('click', () => {
    if (EX.obra !== null && FIRMES.length) { elegirObra(null); pintar(); window.scrollTo(0, 0); }   // de una obra, a toda la empresa
    else vimecoVolver('menu.html');
  });

  let puedeVer = code === '0000';
  if (!puedeVer) {
    try { const u = await getUsuario(code); puedeVer = !!(u && (u.admin || u.reportes)); } catch (_) {}
  }
  if (!puedeVer) { window.location.href = 'menu.html'; return; }

  const app = $('rx-app');
  document.querySelector('.rx').style.setProperty('--rx-hdr', (document.querySelector('.app-header')?.offsetHeight || 0) + 'px');
  document.addEventListener('click', e => { if (app.contains(e.target)) onClick(e); else if (EX.menu) { EX.menu = null; pintarCabecera(); } });
  app.addEventListener('input', e => {
    if (e.target.id !== 'rx-q') return;
    Object.assign(EX, { q: e.target.value, prov: null, resp: null, equipo: null, ver: VER_PASO });
    EX.todos = {};
    clearTimeout(_qT);
    _qT = setTimeout(pintarDetalle, 150);
  });
  $('modal-preview-close').addEventListener('click', cerrarFicha);
  $('modal-preview').addEventListener('click', e => { if (e.target.id === 'modal-preview') cerrarFicha(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('modal-preview').classList.contains('hidden')) { cerrarFicha(); return; }
    if (EX.menu) { const id = EX.menu; EX.menu = null; pintarCabecera(); $(id).querySelector('.bt').focus(); }
  });
  initModalRx();

  if (typeof getDolarSnapshot === 'function') getDolarSnapshot().catch(() => {});
  try {
    const eqP = getAllEquipos().catch(() => []);
    const obP = getAllObras().catch(e => { console.error('getAllObras:', e); return []; });
    ALL_RAW = await getHistorial(code, true);
    (await eqP).forEach(e => { if (e.patente) PATENTES[e.codigo] = e.patente; });
    OBRAS = await obP;
    OBRA_CANON = new Map(OBRAS.map(o => [normObraNombre(o.nombre), o.nombre]));
    const corte = driveCutoff(ALL_RAW);
    FIRMES = ALL_RAW.filter(oc => (oc.timestamp || 0) >= corte && esCompraFirme(oc) && !esOCPrueba(oc))
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    PROV_KEY = indiceProveedores(FIRMES);
    asignarColores();
    app.removeAttribute('aria-busy');
    if (FIRMES.length) {
      const primera = FIRMES.reduce((m, oc) => oc.timestamp ? Math.min(m, oc.timestamp) : m, Infinity);
      PRIMERA_OC = isFinite(primera) ? primera : Date.now();
      if (!periodos().some(([k]) => k === EX.per)) EX.per = 0;
      recalcular();
    }
    llegar(new URLSearchParams(location.search));
    remitosPorOCAsync().then(m => { remitosPorOC = m; }).catch(() => {});
  } catch (e) {
    console.error('getHistorial:', e);
    app.innerHTML = '<div class="rx-cargando">No se pudieron cargar las órdenes. Revisá tu conexión y recargá.</div>';
  }
});

// Cómo se llega: ?obra=NOMBRE (la ficha de una obra), ?equipo=CÓDIGO (la de un equipo) o ?tab=
// (los tips del menú y los links de antes, cuando había pestañas; ?ficha= era la clave de la obra).
function llegar(qs) {
  const ficha = qs.get('ficha') && obraPorKey(qs.get('ficha'));
  const pedida = ficha ? ficha.nombre : qs.get('obra');
  if (pedida) {
    const k = canonObra(pedida);
    if (MOD.some(a => a.k === k)) elegirObra(k, false);
  }
  history.replaceState({ obra: EX.obra }, '', location.pathname + (EX.obra === null ? '' : '?obra=' + encodeURIComponent(EX.obra)));
  window.addEventListener('popstate', e => {
    if (!FIRMES.length) return;
    elegirObra(e.state?.obra ?? null, false);
    cerrarModal();
    pintar();
  });
  if (qs.get('equipo') && FIRMES.length) {
    Object.assign(EX, { equipo: qs.get('equipo'), per: 0 });
    abrirSec('ocs');
    return;
  }
  if (qs.get('tab') === 'resumen') EX.resumen = true;
  pintar();
  if (!FIRMES.length) return;
  if (qs.get('tab') === 'obras') $('rx-to').scrollIntoView({ block: 'start' });
  if (qs.get('tab') === 'explorar') $('rx-td').scrollIntoView({ block: 'start' });
}
