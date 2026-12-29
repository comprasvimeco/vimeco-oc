/* ===================================================
   VIMECO OC — Reportes: el Detalle
   reportesDetalle.js

   El buscador y las secciones, que se abren de a una: proveedores, precios,
   pendientes, responsables, equipos (con Activos prendido) y la lista de OC.
   Cada renglón cerrado ya dice lo principal.

   - Proveedores, responsables y equipos: una tabla con la barra partida por
     obra (el color de cada una); al tocar una fila, sus últimas OC.
   - La lista de OC se ordena tocando «Fecha» o «Importe».
   - Buscando: a quién o a qué ir, quién lo vende más barato (reportesPrecios.js,
     en todas las compras) y las OC que coinciden.
   =================================================== */

const RANK_VER = 8;    // filas de cada tabla antes de «Ver todos»
const PEND_VER = 5;    // pendientes de cada tipo antes de «Ver todas»
const FILA_OCS = 4;    // OC al abrir una fila
const IR_MAX = 4;      // coincidencias por tipo al buscar

// Qué agrupa cada tabla: clave, nombre y el filtro que pone en la lista de OC.
const GRUPOS = {
  prov:   { attr: 'fp', key: oc => PROV_KEY(oc), nom: oc => oc.proveedor?.nombre || 'Sin proveedor' },
  resp:   { attr: 'fr', key: respKey, nom: respLabel },
  equipo: { attr: 'fe', key: oc => oc.equipo?.codigo || '—', nom: oc => equipoLabel(oc.equipo) },
};

const filtrosLista = () => Object.entries(GRUPOS).filter(([f]) => EX[f] !== null).map(([f, G]) => {
  const oc = FIRMES.find(x => G.key(x) === EX[f]);
  return { f, n: (oc && G.nom(oc)) || EX[f] };
});

// ===================================================
//  La lista de OC
// ===================================================
function listaOC() {
  const terms = terminosBusqueda(EX.q), v = EX.orden === 'importe' ? oc => ars(oc) || 0 : oc => oc.timestamp || 0;
  return enPeriodo().filter(oc => deObra(oc) && Object.entries(GRUPOS).every(([f, G]) => EX[f] === null || G.key(oc) === EX[f]) &&
    (!terms.length || coincideOC(oc, terms))).sort((a, b) => (v(a) - v(b)) * EX.dir);
}

function listaHtml() {
  const l = listaOC(), terms = terminosBusqueda(EX.q), hl = s => resaltarTxt(s, terms, esc), fil = filtrosLista();
  const porArt = EX.prov !== null;   // con el proveedor ya elegido, lo que cambia es el artículo
  const ho = (k, n) => {
    const on = EX.orden === k;
    return `<button type="button" class="rx-ho${on ? ' on' : ''}" data-orden="${k}" aria-label="Ordenar por ${n.toLowerCase()}${on ? (EX.dir < 0 ? ', ahora de mayor a menor' : ', ahora de menor a mayor') : ''}">${n} ${on ? (EX.dir < 0 ? '↓' : '↑') : '↕'}</button>`;
  };
  const fila = oc => {
    const cur = curOC(oc), prov = hl(oc.proveedor?.nombre || 'Sin proveedor'), vieja = (oc.timestamp || 0) < finHoy() - RES_SINFACT_DIAS * DIA;
    const nota = cur === 'USD' && ars(oc) != null ? `<span class="rx-s">${esc(money(ars(oc)))}</span>`
      : vieja && estadoFacturaOC(oc).estado === 'sin' ? '<span class="rx-s rx-ojo">sin factura</span>' : '';
    // Buscando un artículo, su precio en esa OC.
    const hit = terms.length ? itemsCoincidentes(oc, terms)[0] : null, pu = hit ? _precioItem(hit, cur) : '';
    const nro = terms.some(t => /\d/.test(t) && normTxt(oc.nroOC).includes(t)) ? `OC ${hl(oc.nroOC)} · ` : '';
    return `<button type="button" class="rx-oc rx-ray" style="--c:${colorDe(obraKey(oc))}" data-oc="${esc(oc.nroOC)}"><span class="f rx-s">${dm(oc.timestamp)}</span>
      <span class="p"><b>${porArt ? artsTxt(oc, terms) || 'Sin artículos' : prov}</b><span class="rx-s">${porArt ? 'OC ' + hl(oc.nroOC) : nro + artsTxt(oc, terms)}${pu ? ` · ${esc(pu)}` : ''}</span></span>
      <span class="o">${hl(obraLabel(obraKey(oc)))}</span><span class="r rx-s">${hl(respLabel(oc))}</span><span class="d">${esc(money(oc.total, cur))}${nota}</span></button>`;
  };
  const cab = fil.length || terms.length || l.length > 1 ? `<div class="rx-filt${fil.length || terms.length ? '' : ' solo'}">${fil.map(f => `<button type="button" class="rx-chip" data-quitar="${f.f}" title="Quitar el filtro">${esc(f.n)} ✕</button>`).join('')}
      ${fil.length || terms.length ? `<span class="rx-s">${ocs(l.length)} · ${esc(money(sumARS(l)))}</span>` : ''}${l.length > 1 ? `<span class="ord">${ho('fecha', 'Fecha')}${ho('importe', 'Importe')}</span>` : ''}</div>` : '';
  if (!l.length) return `${cab}<p class="rx-s rx-nada">${fil.length || terms.length ? 'Ninguna OC coincide en este período.' : sinOCTxt + '.'}</p>`;
  return `${cab}<div class="rx-th o"><span>${ho('fecha', 'Fecha')}</span><span>${porArt ? 'Artículo' : 'Proveedor'}</span><span>${esc(voc('Centro'))}</span><span>Responsable</span><span class="d">${ho('importe', 'Importe')}</span></div>
    <div class="rx-tab">${l.slice(0, EX.ver).map(fila).join('')}</div>
    ${l.length > EX.ver ? `<button type="button" class="rx-lk" data-mas="1">Ver ${l.length - EX.ver > VER_PASO * 2 ? `${VER_PASO * 2} más de ${l.length - EX.ver}` : `${l.length - EX.ver} más`}</button>` : ''}`;
}

// ===================================================
//  Proveedores, responsables y equipos
// ===================================================
const iniciales = n => {
  const p = String(n).split(/\s+/).filter(w => !/^(de|del|el|la|los|las|y)$/i.test(w) && /^[a-záéíóúñ0-9]/i.test(w) && (w.length > 2 || /^[A-ZÁÉÍÓÚÑ]/.test(w)));
  return ((p[0] || n || '?')[0] + ((p[1] || '')[0] || '')).toUpperCase();
};
// Los artículos que más veces aparecen.
function artsFrecuentes(list, n) {
  const m = new Map();
  list.forEach(oc => (oc.items || []).forEach(it => {
    const k = normDesc(it.desc);
    if (!k) return;
    if (!m.has(k)) m.set(k, { d: it.desc, n: 0 });
    m.get(k).n++;
  }));
  return [...m.values()].sort((a, b) => b.n - a.n).slice(0, n).map(x => x.d);
}

function rankHtml(tipo, l, total) {
  const G = GRUPOS[tipo], g = agrupar(l, G.key, G.nom), mx = g[0]?.total || 1, eq = tipo === 'equipo';
  if (!g.length) return `<p class="rx-s rx-nada">${sinOCTxt}.</p>`;
  const todos = EX.todos[tipo] || g.length <= RANK_VER + 1;
  const titulo = { prov: 'Proveedor', resp: 'Responsable', equipo: voc('Activo') }[tipo];
  const fila = x => {
    const os = l.filter(oc => G.key(oc) === x.key), porObra = agrupar(os, obraKey, (oc, k) => obraLabel(k)), k = tipo + '|' + x.key, ab = EX.fila === k;
    const e = eq ? os[0].equipo : null, nom = eq ? e.tipo || e.codigo : x.label;
    const frec = tipo === 'prov' ? artsFrecuentes(os, 1)[0] : '';
    const sub = tipo === 'prov' ? ocs(x.n) + (frec ? ' · ' + frec : '')
      : tipo === 'resp' ? `${ocs(x.n)} · ${money(x.total / x.n)} por OC`
      : `${e.codigo}${patenteDe(e) ? ` (${patenteDe(e)})` : ''} · ${ocs(x.n)}`;
    const nombres = porObra.slice(0, 2).map(y => y.label).join(', ') + (porObra.length > 2 ? ` y ${porObra.length - 2} más` : '');
    const medio = eq ? `<span class="rx-s dos">${esc(artsFrecuentes(os, 3).join(', '))}</span>`
      : `<span class="seg" style="width:${Math.max(2, x.total / mx * 100).toFixed(1)}%">${porObra.map(y => `<i style="--c:${colorDe(y.key)};flex:${(y.total / (x.total || 1)).toFixed(4)}" title="${esc(y.label)}: ${esc(money(y.total))}"></i>`).join('')}</span><span class="rx-s dos">${esc(nombres)}</span>`;
    return `<div class="g"><button type="button" class="rx-gru" data-fila="${esc(k)}" aria-expanded="${ab}">${FLECHA}<span class="ini" aria-hidden="true">${esc(iniciales(nom))}</span>
        <span><b>${esc(nom)}</b><span class="rx-s dos">${esc(sub)}</span></span><span class="me">${medio}</span><span class="rx-s ult">${dm(os[0].timestamp)}</span><span class="d"><b>${esc(money(x.total))}</b><span class="rx-s">${pctTxt(x.total, total)}</span></span></button>
      ${ab ? `<div class="rx-sub">${os.slice(0, FILA_OCS).map(oc => `<button type="button" class="li" data-oc="${esc(oc.nroOC)}"><span class="rx-s">${dm(oc.timestamp)}</span><span>${artsTxt(oc) || 'Sin artículos'}</span><span class="rx-s">${esc(tipo === 'prov' ? obraLabel(obraKey(oc)) : oc.proveedor?.nombre || 'Sin proveedor')}</span><b class="d">${esc(money(oc.total, curOC(oc)))}</b></button>`).join('')}
        ${x.n > FILA_OCS ? `<button type="button" class="rx-lk" data-${G.attr}="${esc(x.key)}">Ver sus ${x.n} OC</button>` : ''}</div>` : ''}</div>`;
  };
  return `<div class="rx-th g"><span></span><span></span><span>${esc(titulo)}</span><span>${eq ? 'Qué se compró' : esc(voc('En qué centros'))}</span><span>Última</span><span class="d">Comprado</span></div>
    <div class="rx-tab">${(todos ? g : g.slice(0, RANK_VER)).map(fila).join('')}</div>
    ${todos ? '' : `<button type="button" class="rx-lk" data-todos="${tipo}">Ver ${eq ? voc('todos los activos') : 'los'} ${eq ? `(${g.length})` : g.length}</button>`}`;
}

// ===================================================
//  Precios y pendientes
// ===================================================
function preciosSecHtml() {
  const l = SUBAS.map((x, i) => ({ x, i })).filter(({ x }) => deObra(x.ult.oc));
  if (!l.length) return '<p class="rx-s rx-nada">La última compra de cada artículo se compara con la anterior al mismo proveedor.</p>';
  return `<div class="rx-th p"><span>Artículo y proveedor</span><span class="d">Antes</span><span class="d">Ahora</span><span class="d">Suba</span><span>Más barato en</span></div>
    <div class="rx-tab">${l.map(({ x, i }) => {
      const u = x.ult, b = x.barato, p = v => esc(precioTxt(v, u.cur));
      return `<button type="button" class="rx-pr" data-precio="${i}"><span><b>${esc(mayus(u.desc))}</b><span class="rx-s">${esc(u.pn)}</span><span class="rx-s cel">De ${p(x.prev.pu)} a ${p(u.pu)}</span></span>
        <span class="d rx-s an">${p(x.prev.pu)}</span><span class="d ah">${p(u.pu)}</span><b class="d rx-ojo su">+${Math.round(x.dif * 100)}%</b>
        <span class="ba">${b ? `<span class="rx-s cel">Más barato en </span><span class="rx-bien">${esc(b.pn)}</span><span class="rx-s">${p(b.pu)}, ${Math.round((1 - b.pu / u.pu) * 100)}% menos</span>` : '<span class="rx-s">Ningún otro lo vendió más barato</span>'}</span></button>`;
    }).join('')}</div>`;
}

function pendientesHtml(sf, sr) {
  const hoy = finHoy(), dias = oc => Math.floor((hoy - (oc.timestamp || 0)) / DIA);
  const bloque = (tipo, titulo, l, fila, pie) => `<div><h3>${titulo}${l.length ? ` · ${esc(money(sumARS(l)))}` : ''}</h3>
      ${l.length ? `<div class="rx-tab">${(EX.todos[tipo] ? l : l.slice(0, PEND_VER)).map(fila).join('')}</div>` : '<p class="rx-s rx-nada">Todo al día.</p>'}
      <div class="rx-pie">${l.length > PEND_VER && !EX.todos[tipo] ? `<button type="button" class="rx-lk" data-todos="${tipo}">Ver las ${l.length}</button>` : ''}${l.length ? pie : ''}</div></div>`;
  const cab = (oc, sub) => `<button type="button" class="t" data-oc="${esc(oc.nroOC)}"><span><b>${esc(oc.proveedor?.nombre || 'Sin proveedor')}</b><span class="rx-s">${sub}</span></span><b class="nw">${esc(money(oc.total, curOC(oc)))}</b></button>`;
  const ray = oc => `class="rx-pe rx-ray" style="--c:${colorDe(obraKey(oc))}"`, nom = oc => esc(obraLabel(obraKey(oc)));
  const usaRubros = MOD.some(a => a.conRubros);
  return `<div class="rx-grs${usaRubros ? '' : ' uno'}">
    ${bloque('sf', 'Sin factura', sf, oc => `<div ${ray(oc)}>${cab(oc, `${nom(oc)} · hace ${dias(oc)} días`)}</div>`, '<a class="rx-lk" href="facturas.html">Ir a Facturas</a>')}
    ${usaRubros ? bloque('sr', 'Sin rubro', sr, oc => {
      const o = obraPorNombre(oc.obra);
      return `<div ${ray(oc)}>${cab(oc, `${nom(oc)} · ${artsTxt(oc)}`)}${EX.asignar === oc.nroOC
        ? `<div class="rx-op">${rubrosList(o.rubros).map(r => `<button type="button" data-asignar="${esc(oc.nroOC)}" data-rid="${esc(r.id)}" data-okey="${esc(o.key)}">${esc(r.nombre)}</button>`).join('')}</div>`
        : `<button type="button" class="rx-lk" data-asg="${esc(oc.nroOC)}">Asignar rubro</button>`}</div>`;
    }, '') : ''}</div>`;
}

// ===================================================
//  Las secciones
// ===================================================
function pintarDetalle() {
  const terms = terminosBusqueda(EX.q);
  if ($('rx-q').value !== EX.q) $('rx-q').value = EX.q;
  $('rx-dp').textContent = terms.length ? '' : lapso();
  if (terms.length) { $('rx-det').innerHTML = busquedaHtml(terms); return; }

  const l = enPeriodo().filter(deObra), t = sumARS(l), B = s => `<b>${esc(s)}</b>`;
  const gp = agrupar(l, GRUPOS.prov.key, GRUPOS.prov.nom), gr = agrupar(l, GRUPOS.resp.key, GRUPOS.resp.nom);
  const lEq = vocActivos() ? l.filter(oc => oc.equipo?.codigo) : [], ge = agrupar(lEq, GRUPOS.equipo.key, GRUPOS.equipo.nom);
  const subas = subasDeAca(), sf = ocsSinFactura(), sr = ocsSinRubro();
  const pend = [sf.length && `${B(sf.length)} OC sin factura hace más de ${RES_SINFACT_DIAS} días`, sr.length && `${B(sr.length)} ${sf.length ? '' : 'OC '}sin rubro`].filter(Boolean).join(' y ');

  const S = [
    ['prov', 'Proveedores', gp.length, !gp.length ? sinOCTxt : gp.length > 3
      ? `Los tres mayores juntan el ${B(pctTxt(gp.slice(0, 3).reduce((s, x) => s + x.total, 0), t))}. El primero es ${B(gp[0].label)}.` : `${gp.length > 1 ? 'El mayor' : 'El único'} es ${B(gp[0].label)}.`,
      () => rankHtml('prov', l, t)],
    ['prec', 'Precios', subas.length, subas.length
      ? (subas.length === 1 ? 'Subió 10% o más en los últimos 30 días: ' : 'Subieron 10% o más en los últimos 30 días. El que más pesa: ') + B(mayus(corto(subas[0].ult.desc))) + '.'
      : 'Ninguno subió 10% o más en los últimos 30 días.', preciosSecHtml],
    ['pend', 'Pendientes', sf.length + sr.length, pend ? pend + '.' : 'Todo al día.', () => pendientesHtml(sf, sr)],
    ['resp', 'Responsables', gr.length, gr.length ? `${B(gr[0].label)} hizo el ${B(pctTxt(gr[0].total, t))} de las compras.` : sinOCTxt, () => rankHtml('resp', l, t)],
  ];
  if (ge.length) S.push(['eq', voc('Activo.p'), ge.length, `${B(money(sumARS(lEq)))} ${esc(voc('en compras para activos'))}. ${ge.length > 1 ? `El mayor gasto: ${B(ge[0].label)}.` : B(ge[0].label) + '.'}`, () => rankHtml('equipo', lEq, sumARS(lEq))]);
  S.push(['ocs', 'Órdenes de compra', l.length, l.length ? `Todas las del período, por ${B(money(t))}.` : sinOCTxt, listaHtml]);

  $('rx-det').innerHTML = S.map(([k, n, c, s, cuerpo]) => `<div class="rx-des"><button type="button" class="rx-sec" id="rx-s-${k}" data-sec="${k}" aria-expanded="${EX.sec === k}">${FLECHA}<b>${esc(n)}</b><span class="rx-s">${s}</span><span class="num">${nf(c)}</span></button>
    ${EX.sec === k ? `<div class="rx-den in">${cuerpo()}</div>` : ''}</div>`).join('');
}

// ===================================================
//  Buscando
// ===================================================
function busquedaHtml(terms) {
  const dice = s => { const n = normTxt(s); return terms.every(x => n.includes(x)); };
  const ir = (tipo, attr, key, nom) => agrupar(FIRMES, key, nom).filter(g => g.key !== '—' && g.label && dice(g.label)).slice(0, IR_MAX)
    .map(g => `<button type="button" class="rx-chip" data-${attr}="${esc(g.key)}">${esc(g.label)} <span class="rx-s">${esc(tipo)}</span></button>`).join('');
  const chips = ir('proveedor', 'fp', GRUPOS.prov.key, GRUPOS.prov.nom) + ir(voc('centro'), 'ira', obraKey, (oc, k) => obraLabel(k)) +
    ir('responsable', 'fr', GRUPOS.resp.key, GRUPOS.resp.nom) + (vocActivos() ? ir(voc('activo'), 'fe', GRUPOS.equipo.key, GRUPOS.equipo.nom) : '');
  const precios = preciosHtml(terms);
  const n = listaOC().length, tot = FIRMES.filter(oc => deObra(oc) && coincideOC(oc, terms)).length;
  if (!chips && !precios && !tot) {
    return `<div class="rx-bl"><p>No hay nada con «${esc(EX.q.trim())}»${EX.obra === null ? '' : ` en ${esc(obraLabel(EX.obra))}`}.</p><p class="rx-s">Probá con menos letras o con otra palabra.</p></div>`;
  }
  return (chips ? `<div class="rx-bl"><h3>Ir a</h3><div class="rx-cos">${chips}</div></div>` : '') +
    (precios ? `<div class="rx-bl"><h3>Quién lo vende más barato</h3><p class="rx-s">Último precio de cada proveedor, en todas las compras.</p>${precios}</div>` : '') +
    `<div class="rx-bl"><h3>Órdenes de compra, ${esc(lapso())}</h3>${n ? listaHtml() : '<p class="rx-s">Ninguna en este período.</p>'}
      ${tot > n ? `<button type="button" class="rx-lk" data-siempre="1">${n ? `Ver también ${tot - n === 1 ? 'la de otro período' : `las ${tot - n} de otros períodos`}` : `Ver ${ocs(tot)} de otros períodos`}</button>` : ''}</div>`;
}
