/* ===================================================
   VIMECO OC — Reportes: las obras
   reportesObras.js

   El análisis de cada obra (MOD), su tabla y las ventanas de un rubro y del
   presupuesto. Usa lo de reportes.js y el presupuesto y plazo de
   js/presupuesto.js.

   - Una fila por obra: lo comprado en el período y, desde su inicio, cuánto del
     presupuesto y del plazo lleva. Las que no tienen presupuesto (o están
     inactivas) y compraron van aparte, en «Otras compras».
   - Se abre una por vez: compras por mes, rubros contra su presupuesto y
     proveedores. Con la obra ya elegida la curva está arriba: van sus últimas OC.
   - Cada obra va en la moneda de su presupuesto (sin presupuesto, en pesos):
     las OC en la otra moneda se pasan al dólar oficial de su fecha. Los totales
     de la empresa, en pesos. No se comparan rubros entre obras.
   =================================================== */

let OBRAS = [];                 // /obras completas (con presupuesto, plazo y rubros)
let OBRA_CANON = new Map();     // nombre normalizado → nombre en /obras
let MOD = [];                   // el análisis de cada obra: las de /obras y las que sólo están en sus OC
const RITMO_UMBRAL = 8;         // puntos de % gastado por encima del % de plazo = gasto adelantado
const OTRAS_VER = 6;            // filas de «Otras compras» antes de «Ver todas»

// Las OC guardan el NOMBRE de la obra: «Edificio  belgrano» y «Edificio Belgrano»
// son la misma. Se agrupa por el nombre que tiene en /obras.
function canonObra(nombre) { return OBRA_CANON.get(normObraNombre(nombre)) || nombre; }
const obraPorKey = k => OBRAS.find(o => o.key === k) || null;
const obraPorNombre = n => OBRAS.find(o => normObraNombre(o.nombre) === normObraNombre(n)) || null;
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

// Monto de una OC en la moneda de la obra. null = no hay cotización para pasarla.
function enMoneda(oc, cur) {
  if (cur !== 'USD') return ars(oc);
  const total = Number(oc.total) || 0;
  if (oc.moneda === 'USD') return total;
  const snap = oc.cotizacion || (typeof getDolarCached === 'function' ? getDolarCached() : null);
  const r = snap?.oficial?.venta || snap?.oficial?.compra;
  return r ? total / r : null;
}

// ===================================================
//  Análisis de una obra
// ===================================================
// `ocs`: sus compras firmes.
function analizarObra(o, ocs) {
  const ed = presEdicion(o);
  const pres = ed.total, cur = pres ? ed.moneda : 'ARS';
  const val = oc => enMoneda(oc, cur) || 0;
  const suma = l => l.reduce((s, oc) => s + val(oc), 0);
  const gast = suma(ocs);

  let pl = null;
  if (ed.n && ed.inicio) {
    const plazo = { inicio: ed.inicio, n: ed.n, unidad: ed.unidad };
    pl = { ini: plazoFecha(ed.inicio), fin: plazoFin(ed.inicio, ed.n, ed.unidad), p: plazoAvance(plazo),
      empezo: plazoFecha(ed.inicio) <= new Date(), txt: ed.unidad === 'meses' ? plural(ed.n, 'mes', 'meses') : plural(ed.n, 'día corrido', 'días corridos') };
  }

  // Rubros de la obra, más los que ya no están pero quedaron nombrados en sus OC.
  const lista = rubrosList(o.rubros);
  const porId = new Map(lista.map(r => [r.id, { id: r.id, n: r.nombre, p: ed.rubros[r.id] || 0, g: 0, ocs: [] }]));
  const porNombre = new Map([...porId.values()].map(r => [normTxt(r.n), r]));
  const viejos = new Map(), sinRubro = [];
  ocs.forEach(oc => {
    const rb = oc.rubro;
    if (!rb || (!rb.id && !rb.nombre)) { sinRubro.push(oc); return; }
    let R = porId.get(rb.id) || porNombre.get(normTxt(rb.nombre));
    if (!R) {
      const k = 'x:' + normTxt(rb.nombre || rb.id);
      if (!viejos.has(k)) viejos.set(k, { id: k, n: rb.nombre || rb.id, p: 0, g: 0, ocs: [], viejo: true });
      R = viejos.get(k);
    }
    R.g += val(oc);
    R.ocs.push(oc);
  });
  const rubros = [...porId.values(), ...viejos.values()];
  const repartido = rubros.reduce((s, r) => s + r.p, 0);
  const gp = pres ? pct(gast, pres) : 0;
  const ritmo = pres && pl && pl.empezo ? gp - Math.min(pl.p, 100) : null;

  return { o, ocs, cur, val, gast, pres, pl, gp, ritmo, rubros, conRubros: lista.length > 0,
    sinRubro, sinRubroG: suma(sinRubro), otrosPres: pres && repartido ? pres - repartido : 0 };
}

// Se rehace al cargar y cuando cambia un rubro o un presupuesto; lo demás sólo filtra.
function recalcular() {
  const porK = new Map();
  agrupar(FIRMES, obraKey, () => '').forEach(g => porK.set(g.key, FIRMES.filter(oc => obraKey(oc) === g.key)));
  const vistas = new Set();
  MOD = OBRAS.filter(o => !OBRAS_PRUEBA.has(normObraNombre(o.nombre))).map(o => {
    const k = canonObra(o.nombre);
    if (vistas.has(k)) return null;   // la misma cargada dos veces
    vistas.add(k);
    return { ...analizarObra(o, porK.get(k) || []), k, n: k };
  }).filter(Boolean);
  // Las OC sin obra, o de una que ya no está en /obras.
  porK.forEach((l, k) => { if (!vistas.has(k)) MOD.push({ ...analizarObra({ nombre: obraLabel(k), activa: true }, l), k, n: obraLabel(k) }); });
  SUBAS = subasDePrecio(FIRMES, { norm: normDesc, prov: PROV_KEY, ahora: Date.now(), aPesos: aPesosHoy });
}

// ===================================================
//  La tabla
// ===================================================
// Lo primero que hay que saber de la obra: { k: color, t }.
function fraseObra(a) {
  if (!a.o.activa) return { k: 's', t: 'Inactiva' + (a.pres ? `, usó el ${a.gp}% del presupuesto` : '') };
  if (!a.pres) return { k: 's', t: '' };
  if (a.gast > a.pres) return { k: 'mal', t: 'Se pasó del presupuesto' };
  const exc = a.rubros.filter(r => r.p && r.g > r.p).sort((x, y) => y.g / y.p - x.g / x.p);
  if (exc.length > 1) return { k: 'mal', t: `${exc.length} rubros se pasaron` };
  if (exc.length) return { k: 'mal', t: `${exc[0].n} se pasó ${pasado(exc[0]).replace('+', '')}` };
  if (a.ritmo !== null && a.ritmo > RITMO_UMBRAL) return { k: 'ojo', t: 'Gasta más rápido que el plazo' };
  return { k: 's', t: a.ritmo !== null ? 'En ritmo' : 'Dentro del presupuesto' };
}

function pintarObras() {
  const l = enPeriodo(), t = sumARS(l), go = new Map(agrupar(l, obraKey, () => '').map(g => [g.key, g]));
  const O = EX.obra === null ? null : MOD.find(a => a.k === EX.obra);
  const vis = MOD.filter(a => O ? a === O : (a.o.activa && a.pres) || go.has(a.k))
    .sort((x, y) => (go.get(y.k)?.total || 0) - (go.get(x.k)?.total || 0) || x.n.localeCompare(y.n));
  const con = vis.filter(a => a.o.activa && a.pres), sin = vis.filter(a => !con.includes(a));
  const sinVer = EX.todos.otras || sin.length <= OTRAS_VER + 1 ? sin : sin.slice(0, OTRAS_VER);

  const fila = a => {
    const f = fraseObra(a), abierta = EX.abierta === a.k, p = con.includes(a), g = go.get(a.k), queda = a.pres - a.gast;
    const medio = p
      ? `<span class="rx-gp"><span class="rx-s">Gastado</span>${barra(a.gp, a.gast > a.pres ? 'mal' : f.k === 'ojo' ? 'ojo' : '')}<b>${a.gp}%</b>${!a.pl ? '' : a.pl.empezo
          ? `<span class="rx-s">Plazo</span>${barra(a.pl.p, 'pz')}<span class="rx-s">${Math.min(a.pl.p, 100)}%</span>`
          : `<span class="rx-s">Plazo</span><span class="rx-s emp">empieza el ${presDMA(a.pl.ini)}</span>`}</span>
        <span class="rx-q" data-r="${queda < 0 ? 'Se pasó' : 'Disponible'}"><b class="${queda < 0 ? 'rx-mal' : ''}">${queda < 0 ? '−' : ''}${esc(money(Math.abs(queda), a.cur))}</b><span class="rx-s">de ${esc(money(a.pres, a.cur))}</span></span>`
      : `<span class="rx-s rx-ul">${g ? `${ocs(g.n)}, la última el ${dm(l.find(oc => obraKey(oc) === a.k).timestamp)}` : sinOCTxt}</span>`;
    return `<div class="rx-des"><button type="button" class="rx-ob rx-ray${p ? '' : ' sim'}" style="--c:${colorDe(a.k)}" data-ob="${esc(a.k)}" aria-expanded="${abierta}">${FLECHA}
        <span><b class="n">${esc(a.n)}</b>${f.t ? `<span class="e rx-${f.k}">${esc(f.t)}</span>` : ''}</span>
        <span class="g">${esc(money(g?.total || 0))}<span class="rx-s">${pctTxt(g?.total || 0, t)} del total</span></span>${medio}</button>
      ${abierta ? obraAbierta(a, f, g, !!O) : ''}</div>`;
  };

  const sinPres = !con.length;   // sin presupuestos, esas dos columnas no tienen título
  $('rx-to').textContent = voc(O ? 'El centro' : 'Centro.p');
  $('rx-on').textContent = O || sinPres ? '' : `${con.length} con presupuesto${sin.length ? ` · ${sin.length} más con compras` : ''}`;
  $('rx-obras').innerHTML = !vis.length ? `<p class="rx-s rx-nada2">${sinOCTxt}.</p>` : `<div class="rx-ob rx-enc"><span></span><span>${esc(voc('Centro'))}</span><span class="g">Comprado, ${esc(lapsoCorto())}</span>
      <span>${sinPres ? '' : esc(voc('Desde el inicio del centro'))}</span><span class="rx-q">${sinPres ? '' : 'Disponible'}</span></div>
    ${con.map(fila).join('')}${sin.length && con.length ? '<div class="rx-sep">Otras compras</div>' : ''}${sinVer.map(fila).join('')}
    ${sinVer.length < sin.length ? `<div class="rx-ver"><button type="button" class="rx-lk" data-todos="otras">Ver las ${sin.length}</button></div>` : ''}`;
}

const lnBarra = (n, v, sub, p, cls = '') => `<span class="rx-fila"><span>${n}</span><span class="nw"><b>${v}</b> <span class="rx-s">${sub}</span></span></span>${p === null ? '' : barra(p, cls)}`;
const ultimasOC = l => `<div><h3>Últimas OC</h3>${l.slice(0, 4).map(oc => `<button type="button" class="rx-ln rx-fila" data-oc="${esc(oc.nroOC)}"><span>${dm(oc.timestamp)} · ${esc(oc.proveedor?.nombre || 'Sin proveedor')}</span><b>${esc(money(oc.total, curOC(oc)))}</b></button>`).join('')}</div>`;

function obraAbierta(a, f, g, elegida) {
  const m = v => esc(money(v, a.cur)), hoy = mesHoy(), cols = [];
  // Qué se pasó y con qué OC.
  let aviso = '';
  if (f.k === 'mal') {
    const r = a.gast > a.pres ? { g: a.gast, p: a.pres, ocs: a.ocs } : a.rubros.filter(x => x.p && x.g > x.p).sort((x, y) => y.g / y.p - x.g / x.p)[0];
    const oc = cruceOC(r.ocs, a.val, r.p);
    aviso = `<p class="rx-av1 rx-mal">${esc(r.n || voc('El centro'))} costó ${m(r.g)} de ${m(r.p)}.${oc ? ` Se pasó el ${dm(oc.timestamp)} con la OC ${esc(oc.nroOC)}.` : ''}</p>`;
  }
  const rubros = a.rubros.filter(r => r.g || r.p).sort((x, y) => y.g - x.g);
  const porRubro = rubros.length ? `<div><h3>Por rubro</h3>${rubros.map(r => `<button type="button" class="rx-ln" data-de="${esc(a.k)}" data-rubro="${esc(r.id)}">${
      lnBarra(esc(r.n), m(r.g), r.p ? 'de ' + m(r.p) : '', r.p ? r.g / r.p * 100 : null, r.g > r.p ? 'mal' : r.g / r.p >= .85 ? 'ojo' : '')}</button>`).join('')}
      ${a.conRubros && a.sinRubro.length ? `<button type="button" class="rx-ln" data-abre="pend">${lnBarra('Sin rubro', m(a.sinRubroG), 'asignar', null)}</button>` : ''}
      ${a.otrosPres > 0 && rubros.some(r => r.p) ? `<p class="rx-s">Sin repartir en rubros: ${m(a.otrosPres)}</p>` : ''}</div>` : '';

  if (a.ocs.length) {
    if (!elegida) {
      const desde = Math.max(hoy - 11, mesDe(a.ocs[a.ocs.length - 1].timestamp || Date.now()));
      const ms = Array.from({ length: hoy - desde + 1 }, (_, i) => desde + i);
      const cortes = cortesDe(a.ocs, ms);   // con menos de tres meses, por semana
      cols.push(`<div><h3>${cortes.length < 2 ? 'Comprado' : cortes[0].k !== undefined ? 'Compras por mes' : 'Compras por semana'}</h3><p class="rx-s">${esc(money(sumARS(a.ocs)))} en ${ocs(a.ocs.length)} desde el inicio</p>
        ${cortes.length > 1 ? `<div style="--rx-bar:${colorDe(a.k)}">${curvaHtml(cortes, 'rx-deg2', true)}</div>` : ''}</div>`);
    }
    if (elegida || !porRubro) cols.push(ultimasOC(a.ocs));
  }
  if (porRubro) cols.push(porRubro);
  if (a.ocs.length) {
    const provs = agrupar(a.ocs, PROV_KEY, oc => oc.proveedor?.nombre || 'Sin proveedor'), tot = sumARS(a.ocs);
    cols.push(`<div><h3>Por proveedor</h3>${provs.slice(0, 4).map(p => `<div class="rx-ln">${lnBarra(esc(p.label), esc(money(p.total)), pctTxt(p.total, tot), p.total / (provs[0].total || 1) * 100)}</div>`).join('')}
      ${provs.length > 4 ? `<p class="rx-s">y ${plural(provs.length - 4, 'proveedor más', 'proveedores más')}</p>` : ''}</div>`);
  }
  const cambio = a.ocs.some(oc => curOC(oc) !== a.cur) && a.cur === 'USD';
  return `<div class="rx-den">${aviso}
    ${cols.length ? `<div class="rx-tres c${cols.length}">${cols.join('')}</div>` : '<p class="rx-s rx-av1">Todavía no tiene compras.</p>'}
    ${cambio ? '<p class="rx-s">El presupuesto está en dólares: las OC en pesos se pasan al dólar oficial de su fecha.</p>' : ''}
    <div class="rx-pie">${g ? `<button type="button" class="rx-lk" data-fo="${esc(a.k)}">Ver ${g.n === 1 ? 'su OC' : `sus ${g.n} OC`} de ${esc(lapso())}</button>` : ''}
      ${a.o.key ? `<button type="button" class="rx-lk" data-pres="${esc(a.o.key)}">${a.pres || a.pl ? 'Editar presupuesto y plazo' : 'Cargar presupuesto'}</button>` : ''}</div></div>`;
}

// La OC con la que lo comprado pasó el tope (en orden de fecha).
function cruceOC(list, val, tope) {
  let acc = 0;
  return [...list].sort((x, y) => (x.timestamp || 0) - (y.timestamp || 0)).find(oc => (acc += val(oc)) > tope) || null;
}

// ===================================================
//  Asignar rubro
// ===================================================
async function asignarRubro(b) {
  const oc = FIRMES.find(x => x.nroOC === b.dataset.asignar);
  const o = obraPorKey(b.dataset.okey);
  const r = o && rubrosList(o.rubros).find(x => x.id === b.dataset.rid);
  if (!oc || !r) return;
  b.closest('.rx-op')?.querySelectorAll('button').forEach(x => { x.disabled = true; });
  const rubro = { id: r.id, nombre: r.nombre };
  try {
    await patchHistorialEntry(histKeyOf(oc), { rubro });
    oc.rubro = rubro;
    EX.asignar = null;
    recalcular();
    toast(`OC ${oc.nroOC}: ${r.nombre}`, 'success');
  } catch (e) {
    console.error('asignarRubro:', e);
    toast('No se pudo guardar el rubro. Revisá tu conexión.', 'error');
  }
  pintar();
}

// ===================================================
//  Ventanas
// ===================================================
let PRES = null;

function abrirModal(kicker, titulo, cuerpo, pie) {
  $('rx-mk').textContent = kicker;
  $('rx-mt').textContent = titulo;
  $('rx-mb').innerHTML = cuerpo;
  $('rx-mf').innerHTML = pie || '';
  $('rx-mf').classList.toggle('hidden', !pie);
  $('modal-rx').classList.remove('hidden');
}
function cerrarModal() {
  PRES = null;
  $('modal-rx').classList.add('hidden');
  $('rx-mb').innerHTML = '';
}

function ocFila(oc, a) {
  const it = (oc.items || [])[0];
  return `<div class="rx-ocr">
    <button type="button" class="rx-ocb" data-oc="${esc(oc.nroOC)}">
      <span class="rx-l"><span><b>OC ${esc(oc.nroOC)}</b> <span class="rx-muted">· ${dm(oc.timestamp)}</span></span>
        <span class="rx-muted rx-ell2">${esc(oc.proveedor?.nombre || 'Sin proveedor')}${it ? ' · ' + esc(it.desc) : ''}</span></span>
      <span class="rx-num">${esc(money(a.val(oc), a.cur))}</span></button></div>`;
}

// Un rubro de una obra: cuánto lleva, cuándo se pasó y todas sus OC.
function pintarModalRubro(k, id) {
  const a = MOD.find(x => x.k === k), R = a && a.rubros.find(r => r.id === id);
  if (!R) return;
  const m = v => esc(money(v, a.cur)), p = R.p ? pct(R.g, R.p) : null, notas = [];
  if (R.p && R.g > R.p) {
    const cruce = cruceOC(R.ocs, a.val, R.p);
    if (cruce) notas.push(`El presupuesto se pasó el <b>${dmy(cruce.timestamp)}</b> con la OC ${esc(cruce.nroOC)}.`);
  }
  if (R.ocs.length > 1 && R.g) {
    const pv = new Map();
    R.ocs.forEach(oc => { const n = oc.proveedor?.nombre || 'Sin proveedor'; pv.set(n, (pv.get(n) || 0) + a.val(oc)); });
    const [n, g] = [...pv.entries()].sort((x, y) => y[1] - x[1])[0];
    if (g / R.g >= .5) notas.push(`El ${pct(g, R.g)}% es de ${esc(n)}.`);
  }
  const l = [...R.ocs].sort((x, y) => (y.timestamp || 0) - (x.timestamp || 0));
  abrirModal(a.n, R.n, `
    <div class="rx-row"><div><span class="rx-big rx-big2">${m(R.g)}</span> ${R.p ? `<span class="rx-muted">de ${m(R.p)}</span>` : ''}</div>
      ${p !== null ? `<span class="rx-pill ${p > 100 ? 'rx-bad' : p >= 85 ? 'rx-warn' : 'rx-ok'}">${p}% de lo presupuestado</span>` : ''}</div>
    ${R.viejo ? `<div class="rx-muted">${esc(voc('Este rubro ya no está en el centro, pero quedó en estas OC.'))}</div>` : ''}
    ${notas.length ? `<div>${notas.join(' ')}</div>` : ''}
    ${l.length ? `<div class="rx-list">${l.map(oc => ocFila(oc, a)).join('')}</div>` : '<div class="rx-muted">Todavía no hay compras en este rubro.</div>'}`);
}

// ---- Presupuesto y plazo (el mismo formulario de Obras) ----
function abrirPres(key) {
  const o = obraPorKey(key);
  if (!o) return;
  const ed = presEdicion(o);
  PRES = { key, f: ed, orig: !!(ed.total || ed.n) };
  pintarPres();
}
function pintarPres() {
  const o = obraPorKey(PRES.key), rubros = rubrosList(o.rubros);
  abrirModal('Presupuesto y plazo', o.nombre,
    `<div class="pres-hint">${esc(voc('Opcional. Con ellos, Reportes muestra cuánto del presupuesto se usó y si el centro gasta más rápido de lo que avanza el plazo.'))}</div>` +
      presFormHtml(PRES.f, rubros) +
      (rubros.length ? '' : `<div class="pres-hint">${esc(voc('Los rubros del centro se cargan en Administración → Centros.'))}</div>`),
    `${PRES.orig ? '<button type="button" class="foc-btn foc-btn--del" data-pres-quitar="1">Quitar</button>' : '<span></span>'}
     <div class="foc-foot-r"><button type="button" class="foc-btn foc-btn--sec" data-cerrar="1">Cancelar</button>
       <button type="button" class="foc-btn foc-btn--main" data-pres-guardar="1">Guardar</button></div>`);
  presPintarCalc(PRES.f, rubros, $('modal-rx'));
}

async function guardarPres(quitar, btn) {
  const o = obraPorKey(PRES.key);
  const ids = rubrosList(o.rubros).map(r => r.id);
  let nodos;
  if (quitar) {
    if (!confirm(voc('¿Quitar el presupuesto y el plazo de este centro?') + ' Las OC no se tocan.')) return;
    nodos = { presupuesto: null, plazo: null };
  } else {
    nodos = presNodos(PRES.f, ids);
    if (nodos.error) { toast(nodos.error, 'error'); return; }
  }
  btn.disabled = true;
  try {
    await patchObra(o.key, { presupuesto: nodos.presupuesto, plazo: nodos.plazo });
    if (nodos.presupuesto) o.presupuesto = nodos.presupuesto; else delete o.presupuesto;
    if (nodos.plazo) o.plazo = nodos.plazo; else delete o.plazo;
    cerrarModal();
    recalcular();
    pintar();
    toast(quitar ? 'Presupuesto quitado' : 'Presupuesto guardado', 'success');
  } catch (e) {
    console.error('guardarPres:', e);
    btn.disabled = false;
    toast('No se pudo guardar. Revisá tu conexión.', 'error');
  }
}

function initModalRx() {
  const modal = $('modal-rx');
  modal.addEventListener('click', e => {
    if (e.target === modal || e.target.closest('[data-cerrar]') || e.target.closest('#rx-mx')) { cerrarModal(); return; }
    const oc = e.target.closest('[data-oc]');
    if (oc) { abrirFicha(oc.dataset.oc); return; }
    if (!PRES) return;
    const g = e.target.closest('[data-pres-guardar],[data-pres-quitar]');
    if (g) { guardarPres(!!g.dataset.presQuitar, g); return; }
    const s = e.target.closest('[data-pres-seg]');
    if (s && presOnClick(PRES.f, s)) pintarPres();
  });
  modal.addEventListener('input', e => {
    if (PRES && presOnInput(PRES.f, e.target)) presPintarCalc(PRES.f, rubrosList(obraPorKey(PRES.key).rubros), modal);
  });
  modal.addEventListener('focusout', e => { if (PRES) presOnBlur(e.target); });
  // En captura: corre antes que el Escape de la ficha de OC (reportes.js), que puede estar encima.
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden') && $('modal-preview').classList.contains('hidden')) cerrarModal();
  }, true);
}
