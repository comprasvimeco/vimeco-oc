/* ===================================================
   VIMECO OC — Reportes: precios de lo que se busca
   reportesPrecios.js

   Buscando un artículo, qué le cobró cada proveedor la última vez, del más barato
   al más caro; tocando uno, cómo cambió su precio. Mira todas las compras, no sólo
   las del período ni las de la obra elegida: con una sola compra por mes no habría
   nada que comparar. Compara sólo en la misma moneda y unidad.
   =================================================== */

const PRECIOS_ARTICULOS = 3;   // artículos antes de «Ver los N»
const PRECIOS_PROVS = 5;       // proveedores de cada artículo antes de «Ver los N»

// ===================================================
//  Lógica (sin DOM; tests/precios.test.js)
// ===================================================

// Los renglones que explican la búsqueda: algún término tiene que estar en el artículo y el
// resto, en el artículo o en la OC («cemento corralon» es el cemento de Corralón; «corralon»
// solo no es un artículo).
function renglonCoincide(oc, it, terms, normTxt) {
  const d = normTxt(it.desc);
  if (!terms.some(t => d.includes(t))) return false;
  const oc2 = normTxt([oc.proveedor?.nombre, oc.obra, oc.nroOC, oc.responsable?.nombre].join(' '));
  return terms.every(t => d.includes(t) || oc2.includes(t));
}

// Un resultado por artículo, moneda y unidad, del más comprado al menos.
// deps: { norm: normDesc, normTxt, prov: oc → clave del proveedor }
// provs: del más barato al más caro, por el último precio de cada uno.
function preciosArticulos(ocs, terms, deps) {
  const { norm, normTxt, prov } = deps;
  const porArt = new Map();
  ocs.forEach(oc => {
    const cur = oc.moneda === 'USD' ? 'USD' : 'ARS';
    (oc.items || []).forEach(it => {
      const pu = parseFloat(it.unitario) || 0;
      if (pu <= 0 || !it.desc || !renglonCoincide(oc, it, terms, normTxt)) return;
      const k = norm(it.desc) + '|' + cur;
      if (!porArt.has(k)) porArt.set(k, []);
      porArt.get(k).push({ oc, t: oc.timestamp || 0, pu, cant: parseFloat(it.cant) || 0, cur, desc: it.desc,
        un: norm(it.unidad || ''), unidad: it.unidad || '', p: prov(oc), pn: oc.proveedor?.nombre || 'Sin proveedor' });
    });
  });

  const res = [];
  porArt.forEach(l => {
    // Un renglón sin unidad va con la unidad más usada de ese artículo.
    const cuenta = new Map();
    l.forEach(c => { if (c.un) cuenta.set(c.un, (cuenta.get(c.un) || 0) + 1); });
    const usual = [...cuenta.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const porUn = new Map();
    l.forEach(c => { const u = c.un || usual; if (!porUn.has(u)) porUn.set(u, []); porUn.get(u).push(c); });
    porUn.forEach(compras => {
      compras.sort((a, b) => a.t - b.t);
      const m = new Map();
      compras.forEach(c => { if (!m.has(c.p)) m.set(c.p, []); m.get(c.p).push(c); });
      const provs = [...m.values()].map(cs => {
        const ult = cs[cs.length - 1], prev = cs.length > 1 ? cs[cs.length - 2] : null;
        return { p: ult.p, pn: ult.pn, compras: cs, ult, dif: prev ? (ult.pu - prev.pu) / prev.pu : null };
      }).sort((a, b) => a.ult.pu - b.ult.pu);
      const ult = compras[compras.length - 1];
      res.push({ key: norm(ult.desc) + '|' + ult.cur + '|' + (ult.un || usual), desc: ult.desc, unidad: compras.find(c => c.unidad)?.unidad || '', cur: ult.cur, compras, provs });
    });
  });
  return res.sort((a, b) => b.compras.length - a.compras.length || b.compras[b.compras.length - 1].t - a.compras[a.compras.length - 1].t);
}

// Lo primero que hay que saber de un artículo. `fmt`: precio → texto; `fecha`: timestamp → texto.
function frasePrecio(a, fmt, fecha) {
  const u = a.compras[a.compras.length - 1], barato = a.provs[0];
  if (a.compras.length < 2) return `Una sola compra, a ${fmt(u.pu)} el ${fecha(u.t)}.`;
  if (a.provs.length < 2) {
    const c0 = a.compras[0], v = Math.round((u.pu / c0.pu - 1) * 100);
    if (!v) return `A ${u.pn} le pagás lo mismo desde el ${fecha(c0.t)}: ${fmt(u.pu)}.`;
    return `A ${u.pn} le pagabas ${fmt(c0.pu)} el ${fecha(c0.t)}; ahora, ${fmt(u.pu)} (${v > 0 ? '+' : '−'}${Math.abs(v)}%).`;
  }
  if (u.pu <= barato.ult.pu) return `Lo último que compraste, a ${u.pn}, es el mejor precio que tenés: ${fmt(u.pu)}.`;
  const menos = Math.round((1 - barato.ult.pu / u.pu) * 100);
  return `Lo último se lo compraste a ${u.pn} a ${fmt(u.pu)}. ${barato.pn} te lo vendió a ${fmt(barato.ult.pu)} el ${fecha(barato.ult.t)}: ${menos}% menos.`;
}

if (typeof module !== 'undefined') {
  module.exports = { renglonCoincide, preciosArticulos, frasePrecio };
}

// ===================================================
//  En el buscador
// ===================================================
let ARTS = [];   // los artículos de la última búsqueda (los lee la ventana de un precio)

// Las tarjetas de lo buscado. Vacío si no se buscó un artículo.
function preciosHtml(terms) {
  ARTS = preciosArticulos(FIRMES, terms, { norm: normDesc, normTxt, prov: PROV_KEY });
  const vis = EX.todos.arts ? ARTS : ARTS.slice(0, PRECIOS_ARTICULOS);
  return vis.map((a, i) => {
    const mn = a.provs[0].ult.pu, mx = a.provs[a.provs.length - 1].ult.pu, todos = EX.todos['art' + i] || a.provs.length <= PRECIOS_PROVS + 1;
    const f = v => precioTxt(v, a.cur);
    return `<div class="rx-art"><b>${resaltarTxt(mayus(a.desc), terms, esc)}</b> <span class="rx-s">por ${esc(a.unidad ? a.unidad.toLowerCase() : 'unidad')}${a.cur === 'USD' ? ', en dólares' : ''}</span>
      ${a.compras.length > 1 ? `<p class="rx-s">${esc(frasePrecio(a, f, dm))}</p>` : ''}
      ${(todos ? a.provs : a.provs.slice(0, PRECIOS_PROVS)).map(p => `<button type="button" class="ln2" data-pz-art="${esc(a.key)}" data-pz-prov="${esc(p.p)}" title="Ver cómo cambió el precio">
        <span class="${a.provs.length > 1 && p.ult.pu === mn && mn < mx ? 'rx-bien' : ''}">${esc(p.pn)}</span>${a.provs.length > 1 ? barra(p.ult.pu / mx * 100) : '<span></span>'}<b class="d">${esc(f(p.ult.pu))}</b><span class="rx-s fe">el ${dm(p.ult.t)}</span></button>`).join('')}
      ${todos ? '' : `<button type="button" class="rx-lk" data-todos="art${i}">Ver los ${a.provs.length} proveedores</button>`}</div>`;
  }).join('') + (vis.length < ARTS.length ? `<button type="button" class="rx-lk" data-todos="arts">Ver los ${ARTS.length} artículos</button>` : '');
}

// Un artículo en un proveedor, con la forma de una suba (pintarModalPrecio).
function precioDeArticulo(key, prov) {
  const a = ARTS.find(x => x.key === key), p = a && a.provs.find(x => x.p === prov);
  if (!p) return null;
  const barato = a.provs[0].ult.pu < p.ult.pu ? a.provs[0].ult : null;
  const cantMes = p.compras.filter(c => c.t >= Date.now() - RES_PRECIO_MES * DIA).reduce((s, c) => s + c.cant, 0) / (RES_PRECIO_MES / 30);
  return { ult: p.ult, prev: p.compras[p.compras.length - 2] || null, dif: p.dif, barato, cantMes,
    ahorroMes: barato ? cantMes * (p.ult.pu - barato.pu) : 0, serie: p.compras, todas: true };
}
