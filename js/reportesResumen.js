/* ===================================================
   VIMECO OC — Reportes: la tarjeta de arriba, el Resumen y los precios
   reportesResumen.js

   Usa lo de reportes.js (FIRMES, ars, money, la curva…) y reportesObras.js (MOD,
   el análisis de cada obra).

   - La tarjeta: lo comprado en el período, el presupuesto usado (sin
     presupuestos, la obra con más compras) y la curva.
   - Resumen: un renglón con la frase de los últimos 30 días contra los 30
     anteriores; al abrirlo, qué explica la diferencia y «Para mirar». Hasta
     RES_USO_MIN días desde la primera OC no hay con qué comparar: lo dice.
   - «Para mirar»: alertas por gravedad, cada una abre lo que ya existe.
     Presupuesto, rubro o ritmo → la fila de la obra; precios → su sección; sin
     factura y sin rubro → Pendientes.

   Los umbrales son los iniciales: se afinan con datos reales.
   =================================================== */

const RES_DIA = 864e5;
const RES_PRECIO_SUBA = 0.10;     // suba de precio que se avisa (10% o más)
const RES_PRECIO_RECIENTE = 30;   // días: la compra con el precio nuevo
const RES_PRECIO_VENTANA = 180;   // días: compras anteriores y otros proveedores que cuentan
const RES_PRECIO_MES = 90;        // días para estimar cuánto se compra por mes
const RES_PRECIO_MAX = 3;         // subas sueltas en «Para mirar»; el resto, en una sola
const RES_PAREJO = 0.05;          // variación de 30 días que se considera «casi lo mismo»
const RES_USO_MIN = 60;           // días desde la primera OC para comparar 30 días contra 30
const RES_SINFACT_DIAS = 30;      // sin factura pasados estos días

// ===================================================
//  Lógica (sin DOM; tests/resumen.test.js)
// ===================================================

// La frase de arriba. `obras`: [{ n, d, p }] con lo de los últimos 30 días (d) y
// los 30 anteriores (p) de cada obra, en pesos. {M} es el lugar del monto.
function fraseVariacion(t30, tp30, obras) {
  if (!t30 && !tp30) return { cuerpo: 'No hubo compras en los últimos 60 días.', explica: '' };
  if (!t30) return { cuerpo: 'No hubo compras en los últimos 30 días; en los 30 anteriores, {M}.', explica: '' };
  if (!tp30) return { cuerpo: 'En los últimos 30 días compraste {M}. En los 30 anteriores no hubo compras.', explica: '' };
  const v = t30 / tp30 - 1;
  if (Math.abs(v) < RES_PAREJO) return { cuerpo: 'En los últimos 30 días compraste {M}, casi lo mismo que en los 30 anteriores.', explica: '' };
  const sube = v > 0, dif = t30 - tp30;
  const cuerpo = `En los últimos 30 días compraste {M}, ${Math.round(Math.abs(v) * 100)}% ${sube ? 'más' : 'menos'} que en los 30 anteriores.`;
  const cand = obras.map(o => ({ n: o.n, delta: (o.d || 0) - (o.p || 0) }))
    .filter(o => sube ? o.delta > 0 : o.delta < 0)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  if (!cand.length) return { cuerpo, explica: '' };
  const parte = cand[0].delta / dif, n = cand[0].n;
  let explica;
  if (parte >= .7) explica = sube ? `Casi todo el aumento es ${n}.` : `Casi toda la baja es ${n}.`;
  else if (parte >= .4) explica = sube ? `La mayor parte del aumento es ${n}.` : `La mayor parte de la baja es ${n}.`;
  else explica = sube ? `Lo que más subió fue ${n}.` : `Lo que más bajó fue ${n}.`;
  return { cuerpo, explica };
}

// La frase mientras no hay con qué comparar. `desde`: la fecha de la primera OC, ya escrita.
// `obra`: { n, parte (0 a 100) } de la que más compró, o null si no tiene centro.
function fraseInicio(desde, obra, proveedor) {
  const cuerpo = `Desde el ${desde} compraste {M}.`;
  if (!obra) return { cuerpo, explica: proveedor ? `Tu mayor proveedor es ${proveedor}.` : '' };
  const reparto = obra.parte >= 100 ? `Todo fue para ${obra.n}` : `El ${obra.parte}% fue para ${obra.n}`;
  return { cuerpo, explica: proveedor ? `${reparto} y tu mayor proveedor es ${proveedor}.` : `${reparto}.` };
}

// Subas de precio: la última compra de cada artículo a cada proveedor (en los
// últimos 30 días) contra la anterior al mismo proveedor, en la misma moneda,
// como compara la ficha de la OC (checkOCHistorial, fichaOC.js). Con el más
// barato entre los otros proveedores que vendieron ese artículo (su último
// precio, misma moneda y unidad).
// deps: { norm: normDesc, prov: oc → clave del proveedor, ahora, aPesos?(v, cur) }
function subasDePrecio(ocs, deps) {
  const { norm, prov, ahora } = deps;
  const aPesos = deps.aPesos || (v => v);
  const desde = ahora - RES_PRECIO_VENTANA * RES_DIA;
  const compras = [];
  ocs.forEach(oc => {
    const t = oc.timestamp || 0;
    if (t < desde || t > ahora) return;
    const p = prov(oc);
    if (!p || p === '—') return;
    (oc.items || []).forEach(it => {
      const d = norm(it.desc), pu = parseFloat(it.unitario) || 0;
      if (!d || pu <= 0) return;
      compras.push({ oc, t, d, desc: it.desc, pu, cant: parseFloat(it.cant) || 0, un: norm(it.unidad || ''),
        unidad: it.unidad || '', cur: oc.moneda === 'USD' ? 'USD' : 'ARS', p, pn: oc.proveedor?.nombre || 'Sin proveedor' });
    });
  });
  compras.sort((a, b) => a.t - b.t);
  const mismaUnidad = (a, b) => !a.un || !b.un || a.un === b.un;

  const series = new Map();   // proveedor | artículo | moneda → compras, de la más vieja a la más nueva
  compras.forEach(c => {
    const k = c.p + '|' + c.d + '|' + c.cur;
    if (!series.has(k)) series.set(k, []);
    series.get(k).push(c);
  });

  const subas = [];
  series.forEach(l => {
    const ult = l[l.length - 1];
    if (ult.t < ahora - RES_PRECIO_RECIENTE * RES_DIA) return;
    let prev = null;
    for (let i = l.length - 2; i >= 0; i--) {
      if (l[i].oc !== ult.oc && mismaUnidad(l[i], ult)) { prev = l[i]; break; }
    }
    if (!prev) return;
    const dif = (ult.pu - prev.pu) / prev.pu;
    if (dif < RES_PRECIO_SUBA - 1e-9) return;

    const otros = new Map();   // el último precio de cada otro proveedor
    compras.forEach(c => {
      if (c.d === ult.d && c.cur === ult.cur && c.p !== ult.p && mismaUnidad(c, ult)) otros.set(c.p, c);
    });
    let barato = null;
    otros.forEach(c => { if (c.pu < ult.pu && (!barato || c.pu < barato.pu)) barato = c; });

    const cantMes = l.filter(c => c.t >= ahora - RES_PRECIO_MES * RES_DIA && mismaUnidad(c, ult))
      .reduce((s, c) => s + c.cant, 0) / (RES_PRECIO_MES / 30);
    const ahorroMes = barato ? cantMes * (ult.pu - barato.pu) : 0;
    subas.push({ ult, prev, dif, barato, cantMes, ahorroMes, serie: l.filter(c => mismaUnidad(c, ult)),
      impacto: aPesos((ult.pu - prev.pu) * (cantMes || ult.cant || 1), ult.cur) });
  });
  return subas.sort((a, b) => b.impacto - a.impacto);
}

if (typeof module !== 'undefined') {
  module.exports = { fraseVariacion, fraseInicio, subasDePrecio };
}

// ===================================================
//  La tarjeta de arriba
// ===================================================
let SUBAS = [];   // las subas de precio (las calcula recalcular(), en reportesObras.js)

const mayus = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const corto = (s, n = 60) => s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;

// El dólar de hoy, para ordenar y sumar cosas en distintas monedas.
function aPesosHoy(v, cur) {
  if (cur !== 'USD') return v;
  const snap = typeof getDolarCached === 'function' ? getDolarCached() : null;
  return v * (snap?.oficial?.venta || snap?.oficial?.compra || 0);
}

// Lo que dice la tarjeta (lo usa también el PDF).
function macroDatos() {
  const todo = enPeriodo(), l = todo.filter(deObra), t = sumARS(l), suyas = FIRMES.filter(deObra);
  const ms = meses(), hoy = mesHoy(), porMes = k => sumARS(suyas.filter(oc => mesDe(oc.timestamp || 0) === k));
  const cortes = cortesDe(suyas, ms);

  let sub = ocs(l.length);
  if (EX.mes !== null) {
    const antes = porMes(EX.mes - 1), v = antes ? Math.round((t / antes - 1) * 100) : 0;
    if (EX.mes === hoy) sub += ` · mes en curso, al día ${new Date().getDate()}`;
    else if (antes) sub += ` · ${v ? `${Math.abs(v)}% ${v > 0 ? 'más' : 'menos'} que` : 'lo mismo que'} en ${mesNom(EX.mes - 1)}`;
  } else {
    // El promedio, de los meses cerrados y desde que se le compra.
    const desde = suyas.length ? mesDe(suyas[suyas.length - 1].timestamp || 0) : hoy;
    const cerr = ms.filter(k => k !== hoy && k >= desde);
    if (cerr.length > 1) sub += ` · ${money(cerr.reduce((s, k) => s + porMes(k), 0) / cerr.length)} por mes en promedio`;
    else if (l.length > 1) sub += ` · ${money(t / l.length)} por OC en promedio`;
  }

  const O = EX.obra === null ? null : MOD.find(a => a.k === EX.obra);
  let uso;
  if (O) {
    uso = O.pres
      ? { t: 'Presupuesto usado', v: O.gp + '%', p: O.gp, s: `${money(O.gast, O.cur)} de ${money(O.pres, O.cur)}${O.pl && O.pl.empezo ? `, con el ${Math.min(O.pl.p, 100)}% del plazo` : ''}` }
      : { t: 'Del total de la empresa', v: pctTxt(t, sumARS(todo)), p: pct(t, sumARS(todo)), s: `${money(t)} de ${money(sumARS(todo))}` };
  } else {
    const con = MOD.filter(a => a.o.activa && a.pres);
    const g = con.reduce((s, a) => s + aPesosHoy(a.gast, a.cur), 0), p = con.reduce((s, a) => s + aPesosHoy(a.pres, a.cur), 0);
    const top = agrupar(l, obraKey, (oc, k) => obraLabel(k));
    if (p) uso = { t: 'Presupuesto usado', v: pct(g, p) + '%', p: pct(g, p), s: `${money(g)} de ${money(p)}, en ${con.length} ${voc(con.length === 1 ? 'centro' : 'centro.p')}` };
    else if (top.length > 1) uso = { t: top[0].label, v: pctTxt(top[0].total, t), p: pct(top[0].total, t), s: voc('El centro con más compras: ') + money(top[0].total) };
    else uso = { t: 'Promedio por OC', v: money(l.length ? t / l.length : 0), p: null, s: l.length ? `La mayor, de ${money(Math.max(...l.map(oc => ars(oc) || 0)))}` : '' };
  }
  return { l, t, sub, uso, cortes, titulo: cortes[0]?.k !== undefined ? 'Comprado por mes' : 'Comprado por semana' };
}

function pintarMacro() {
  const M = macroDatos(), box = $('rx-macro'), porMes = M.cortes[0]?.k !== undefined;
  if (EX.obra === null) box.style.removeProperty('--rx-bar'); else box.style.setProperty('--rx-bar', colorDe(EX.obra));
  box.innerHTML = `<div class="rx-nums">
      <div><h3>Comprado de ${esc(lapso())}</h3><div class="rx-gr">${esc(money(M.t))}</div><p class="rx-s">${esc(M.sub)}</p>
        ${EX.mes !== null ? '<button type="button" class="rx-lk" data-mes="x">Volver a todo el período</button>' : ''}</div>
      <div><div class="rx-fila"><h3>${esc(M.uso.t)}</h3><b>${esc(M.uso.v)}</b></div>${M.uso.p === null ? '' : barra(M.uso.p, M.uso.p > 100 ? 'mal' : '')}<p class="rx-s">${esc(M.uso.s)}</p></div>
    </div>
    <div class="rx-graf"><div class="rx-fila"><h3>${M.titulo}</h3><span class="rx-s">${unidadCurva(M.cortes)}${porMes ? ' · tocá un mes' : ''}</span></div>
      ${M.cortes.length > 1 ? curvaHtml(M.cortes, 'rx-deg') : '<p class="rx-s rx-una">Con más semanas de compras, acá vas a ver cómo evoluciona.</p>'}</div>`;
}

// ===================================================
//  Resumen: los últimos 30 días y «Para mirar»
// ===================================================
// { a, b: lo comprado en 30 días y en los 30 anteriores, poco, fr: la frase, m: el monto que lleva }
function treintaDias() {
  const fin = finHoy(), suyas = FIRMES.filter(deObra);
  const entre = (x, y) => suyas.filter(oc => (oc.timestamp || 0) >= fin - x * DIA && (oc.timestamp || 0) < fin - y * DIA);
  const l30 = entre(30, 0), lp30 = entre(60, 30), a = sumARS(l30), b = sumARS(lp30);
  const poco = fin - PRIMERA_OC < RES_USO_MIN * DIA;
  const aca = s => EX.obra === null ? s : s.replace('compraste {M}', 'compraste {M} ' + voc('para este centro'));
  if (poco && suyas.length) {
    const d = new Date(suyas[suyas.length - 1].timestamp || PRIMERA_OC), t = sumARS(suyas);
    const gO = agrupar(suyas, obraKey, (oc, k) => obraLabel(k))[0], gP = agrupar(suyas, PROV_KEY, oc => oc.proveedor?.nombre || '')[0];
    const fr = fraseInicio(`${d.getDate()} de ${MESES_LG[d.getMonth()]}`,
      EX.obra !== null || gO.key === '—' ? null : { n: gO.label, parte: pct(gO.total, t) }, gP.label);
    return { a, b, poco, m: t, fr: { ...fr, cuerpo: aca(fr.cuerpo) } };
  }
  const porObra = new Map();
  [[l30, 'd'], [lp30, 'p']].forEach(([l, campo]) => l.forEach(oc => {
    const k = obraKey(oc);
    if (!porObra.has(k)) porObra.set(k, { n: obraLabel(k), d: 0, p: 0 });
    porObra.get(k)[campo] += ars(oc) || 0;
  }));
  const fr = fraseVariacion(a, b, EX.obra === null ? [...porObra.values()] : []);
  return { a, b, poco, m: a || b, fr: { ...fr, cuerpo: aca(fr.cuerpo) } };
}

// { c: el dato, k: su color, attr: qué abre, t, s }. Primero lo que ya se pasó.
function alertasResumen() {
  const A = [], de = MOD.filter(a => EX.obra === null ? a.o.activa : a.k === EX.obra);
  de.forEach(a => {
    if (!a.pres) return;
    const m = v => money(v, a.cur), attr = `data-ira="${esc(a.k)}"`;
    const cruceTxt = (l, tope) => { const oc = cruceOC(l, a.val, tope); return oc ? ` Se pasó el ${dm(oc.timestamp)}.` : ''; };
    if (a.gast > a.pres) {
      A.push({ orden: 0, k: 'mal', imp: aPesosHoy(a.gast - a.pres, a.cur), attr, c: a.gp + '%',
        t: `${a.n} se pasó del presupuesto`, s: `${m(a.gast)} de ${m(a.pres)}.${cruceTxt(a.ocs, a.pres)}` });
    }
    a.rubros.filter(r => r.p && r.g > r.p).forEach(r => A.push({ orden: 1, k: 'mal', imp: aPesosHoy(r.g - r.p, a.cur), attr, c: pasado(r),
      t: `${r.n} se pasó del presupuesto en ${a.n}`, s: `${m(r.g)} de ${m(r.p)}.${cruceTxt(r.ocs, r.p)}` }));
    if (a.gast <= a.pres && a.ritmo !== null && a.ritmo > RITMO_UMBRAL) {
      A.push({ orden: 2, k: 'ojo', imp: a.ritmo, attr, c: a.gp + '%',
        t: `${a.n} gasta más rápido que el plazo`, s: `${a.gp}% del presupuesto con ${Math.min(a.pl.p, 100)}% del plazo.` });
    }
  });

  const subas = subasDeAca();
  subas.slice(0, RES_PRECIO_MAX).forEach((x, i) => A.push({ orden: 3, k: 'ojo', imp: -i, attr: 'data-abre="prec"', c: `+${Math.round(x.dif * 100)}%`,
    t: `${mayus(corto(x.ult.desc))} subió en ${x.ult.pn}`, s: subaSub(x) }));
  const resto = subas.length - RES_PRECIO_MAX;
  if (resto > 0) A.push({ orden: 4, k: 'ojo', imp: 0, attr: 'data-abre="prec"', c: String(resto),
    t: resto === 1 ? 'Otro precio subió 10% o más' : 'Otros precios subieron 10% o más', s: 'Contra la compra anterior al mismo proveedor.' });

  const sf = ocsSinFactura(), sr = ocsSinRubro();
  if (sf.length) A.push({ orden: 5, k: '', imp: 0, attr: 'data-abre="pend"', c: String(sf.length), t: `OC sin factura hace más de ${RES_SINFACT_DIAS} días`, s: `${money(sumARS(sf))} en total.` });
  if (sr.length) A.push({ orden: 6, k: '', imp: 0, attr: 'data-abre="pend"', c: String(sr.length), t: 'OC sin rubro', s: `${money(sumARS(sr))} que no aparece en ningún rubro.` });
  return A.sort((x, y) => x.orden - y.orden || y.imp - x.imp);
}

// Cuánto se pasó: «+18%» o, si fue mucho, «2,6×».
const pasado = r => r.g / r.p >= 2.5 ? nf(r.g / r.p, 1) + '×' : `+${Math.max(1, Math.round((r.g / r.p - 1) * 100))}%`;

const subasDeAca = () => SUBAS.filter(x => deObra(x.ult.oc));
const precioTxt = (v, cur) => (cur === 'USD' ? 'US$ ' : '$ ') + nf(v, v < 100 && v % 1 ? 2 : 0);

function subaSub(x) {
  const u = x.ult, b = x.barato;
  if (b) return `${b.pn} lo tiene ${Math.round((1 - b.pu / u.pu) * 100)}% más barato.`;
  return `Pasó de ${precioTxt(x.prev.pu, u.cur)} a ${precioTxt(u.pu, u.cur)} entre el ${dm(x.prev.t)} y el ${dm(u.t)}.`;
}

function pintarResumen() {
  const T = treintaDias();
  const frase = esc(T.fr.cuerpo.replace(/\.$/, '')).replace('{M}', `<b>${esc(money(T.m))}</b>`);
  let html = `<button type="button" class="rx-rp" data-res="1" aria-expanded="${EX.resumen}">${FLECHA}<span class="rx-rt"><b>Resumen:</b> ${frase}</span></button>`;
  if (EX.resumen) {
    const A = alertasResumen(), mx = Math.max(T.a, T.b, 1), hasta = new Date(PRIMERA_OC + RES_USO_MIN * DIA);
    const explica = T.poco
      ? [T.fr.explica, `Desde el ${hasta.getDate()} de ${MESES_LG[hasta.getMonth()]} vas a poder comparar un período contra otro.`].filter(Boolean).join(' ')
      : T.fr.explica || (EX.obra !== null ? `Sólo lo comprado para ${obraLabel(EX.obra)}.` : '');
    const cmp = T.poco || !(T.a || T.b) ? '' : `<div>${[['Estos 30 días', T.a, ''], ['Los 30 anteriores', T.b, 'ant']].map(([n, v, c]) =>
      `<div class="rx-cmp"><span class="rx-s">${n}</span>${barra(v / mx * 100, c)}<b>${esc(money(v))}</b></div>`).join('')}</div>`;
    // Una recomendación, sólo si no hay nada que atender.
    const tip = !A.length && T.poco && EX.obra === null && OBRAS.length && !MOD.some(a => a.pres)
      ? `<p class="rx-tip">${icSvg('bulb')}<span>${esc(voc('Cargale presupuesto a tus centros: Reportes te avisa si el gasto se pasa o va más rápido que el plazo.'))}</span></p>` : '';
    html += `${explica || cmp ? `<div class="rx-fra${explica && cmp ? '' : ' uno'}">${explica ? `<p>${esc(explica)}</p>` : ''}${cmp}</div>` : ''}
      <div class="rx-mir"><h3>Para mirar</h3>${A.length ? `<div class="rx-lis">${A.map(x => `<button type="button" class="rx-mi" ${x.attr}><span class="c ${x.k ? 'rx-' + x.k : ''}">${esc(x.c)}</span>
        <span><b>${esc(x.t)}</b><span class="rx-s">${esc(x.s)}</span></span>${FLECHA}</button>`).join('')}</div>`
        : tip || '<p class="rx-s rx-nada">Nada fuera de lo normal.</p>'}</div>`;
  }
  $('rx-res').innerHTML = html;
}

// La OC sin ningún archivo, pasados 30 días. Las que tienen archivos sin rotular no cuentan: no se
// puede afirmar que les falte la factura (estadoFacturaOC, firebase.js). La más vieja, primero.
function ocsSinFactura() {
  const tope = finHoy() - RES_SINFACT_DIAS * DIA;
  return FIRMES.filter(oc => deObra(oc) && (oc.timestamp || 0) < tope && estadoFacturaOC(oc).estado === 'sin').reverse();
}
const ocsSinRubro = () => MOD.filter(a => a.conRubros && (EX.obra === null || a.k === EX.obra)).flatMap(a => a.sinRubro)
  .sort((x, y) => (y.timestamp || 0) - (x.timestamp || 0));

// ===================================================
//  Ventana de un precio
// ===================================================
// «bolsa» → «bolsas», «unidad» → «unidades»; las abreviaturas («kg», «m3», «u.») quedan igual.
function unidadPlural(u) {
  if (!/^[a-záéíóúñ]{4,}$/i.test(u)) return u;
  return /[aeiouáéó]$/i.test(u) ? u + 's' : u + 'es';
}

// `x`: una suba (subasDePrecio) o un artículo con su proveedor (precioDeArticulo).
function pintarModalPrecio(x) {
  if (!x) return;
  const u = x.ult, b = x.barato, cur = u.cur;
  const un = u.unidad ? u.unidad.toLowerCase() : 'unidad';

  // Precio de este proveedor en cada compra, con la línea del más barato.
  const pts = x.serie.slice(-8);
  const W = 500, H = 170, L = 64, B = 22, T = 14, R = 16;
  const vals = pts.map(c => c.pu).concat(b ? [b.pu] : []);
  let mn = Math.min(...vals), mx = Math.max(...vals);
  const pad = (mx - mn) * .15 || mx * .1;
  mn = Math.max(0, mn - pad); mx += pad;
  const xs = k => pts.length === 1 ? (L + W - R) / 2 : L + k * (W - L - R) / (pts.length - 1);
  const ys = v => H - B - (v - mn) / (mx - mn) * (H - B - T);
  const path = pts.map((c, k) => (k ? 'L' : 'M') + xs(k).toFixed(1) + ' ' + ys(c.pu).toFixed(1)).join(' ');
  const ticks = [mn + (mx - mn) * .1, (mn + mx) / 2, mx - (mx - mn) * .1];
  const svg = `<svg class="rx-psvg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Precio de ${esc(u.desc)} en ${esc(u.pn)}, compra por compra">
    ${ticks.map(v => `<line x1="${L}" x2="${W - 4}" y1="${ys(v)}" y2="${ys(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${ys(v) + 4}" text-anchor="end">${esc(nf(v, v < 100 ? 2 : 0))}</text>`).join('')}
    ${b ? `<line x1="${L}" x2="${W - 8}" y1="${ys(b.pu)}" y2="${ys(b.pu)}" stroke="var(--menta-fg)" stroke-dasharray="4 3"/>
      <text x="${W - 10}" y="${ys(b.pu) + 14}" text-anchor="end" style="fill:var(--menta-fg)">${esc(corto(b.pn, 30))} ${esc(precioTxt(b.pu, cur))}</text>` : ''}
    <path d="${path}" fill="none" stroke="var(--lila)" stroke-width="2.5" stroke-linejoin="round"/>
    ${pts.map((c, k) => `<circle cx="${xs(k)}" cy="${ys(c.pu)}" r="${k === pts.length - 1 ? 5 : 3}" fill="var(--lila)" stroke="var(--surface)" stroke-width="2"><title>${dmy(c.t)} · OC ${esc(c.oc.nroOC)}: ${esc(precioTxt(c.pu, cur))}</title></circle>
      <text x="${xs(k)}" y="${H - 5}" text-anchor="middle">${dm(c.t)}</text>`).join('')}
  </svg>`;

  const cant = x.cantMes >= 1 ? nf(x.cantMes, x.cantMes < 10 ? 1 : 0) : null;
  let cuanto = '';
  if (cant) {
    cuanto = `<div><b>Le comprás unas ${cant} ${esc(u.unidad ? unidadPlural(un) : 'unidades')} por mes.</b>${b && x.ahorroMes > 0
      ? ` <span class="rx-muted">Al precio de ${esc(b.pn)} serían <span class="rx-num">${esc(money(x.ahorroMes, cur))}</span> menos por mes.</span>` : ''}</div>`;
  } else if (b) {
    cuanto = `<div class="rx-muted">${esc(b.pn)} lo vendió a ${esc(precioTxt(b.pu, cur))} el ${dm(b.t)}.</div>`;
  }

  const ult2 = [u, x.prev].filter(Boolean).map(c => `
    <div class="rx-ocr"><button type="button" class="rx-ocb" data-oc="${esc(c.oc.nroOC)}">
      <span class="rx-l"><span><b>OC ${esc(c.oc.nroOC)}</b> <span class="rx-muted">· ${dmy(c.t)}</span></span>
        <span class="rx-muted rx-ell2">${esc(c.oc.obra || voc('Sin centro'))} · ${esc(nf(c.cant, c.cant % 1 ? 2 : 0))} ${esc(u.unidad ? (c.cant === 1 ? un : unidadPlural(un)) : 'u.')}</span></span>
      <span class="rx-num">${esc(precioTxt(c.pu, cur))}</span></button></div>`).join('');

  const cuales = x.todas ? 'todas las compras' : `las compras de los últimos ${RES_PRECIO_VENTANA / 30} meses`;
  abrirModal(`Precio por ${un}`, mayus(corto(u.desc, 80)), `
    <div class="rx-row"><div class="rx-l"><span class="rx-k">${esc(u.pn)}</span><span class="rx-big rx-big2">${esc(precioTxt(u.pu, cur))}</span></div>
      ${x.prev && Math.round(x.dif * 100) ? `<span class="rx-pill ${x.dif > 0 ? 'rx-warn' : 'rx-ok'}">${x.dif > 0 ? '+' : '−'}${Math.abs(Math.round(x.dif * 100))}% desde el ${dm(x.prev.t)}</span>` : ''}</div>
    <div class="rx-chart">${svg}</div>
    ${cuanto}
    ${b ? `<div class="rx-muted">${esc(b.pn)}: último precio el ${dmy(b.t)}, en la OC ${esc(b.oc.nroOC)}. Se comparan ${cuales}, en la misma moneda y unidad.</div>`
      : `<div class="rx-muted">${x.todas ? 'Ningún otro proveedor lo vendió más barato.' : `Ningún otro proveedor lo vendió más barato en los últimos ${RES_PRECIO_VENTANA / 30} meses.`}</div>`}
    <div class="rx-mgrp"><h3>${x.prev ? 'Las dos últimas compras' : 'La única compra'}</h3><div class="rx-list">${ult2}</div></div>`);
}
