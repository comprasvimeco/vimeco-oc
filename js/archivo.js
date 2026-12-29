/* VIMECO — Archivo: los archivos de Compras, en carpetas (traída de Leva).

   Tres niveles fijos:
     1. Carpetas por mes, por obra o por proveedor, con cuántas OC tiene cada una.
     2. El listado de OC de esa carpeta, ordenable y con lo que le falta.
     3. La OC como lista de control: OC, presupuesto, facturas, remitos y
        entrega, con tilde lo que está y «Cargar» lo que falta.
   Las listas llevan lo justo para encontrar la OC: monto, obra y demás se ven
   al abrirla. «Incompletas» deja sólo las carpetas y las OC a las que les falta
   la factura o el remito.
   En el teléfono se ve un nivel por vez; en la compu, los tres en columnas, y
   siempre hay una carpeta y una OC abiertas: si no se eligió, la primera
   (`vista` es lo que se ve; `st`, lo elegido, que es lo que va en la URL).
   Dónde estás va en la URL (`?v=obra&f=…&oc=oc:000700000382`), así el botón
   Atrás sube un nivel y un link deja abierta la carpeta.

   A diferencia de Leva no hay índice propio: los archivos siguen en el Drive de
   VIMECO (js/drive.js) y la pantalla se arma con lo que Firebase ya sabe de cada
   OC — `/historial` (carpetas de Drive, `fuenteUrl`, `adjuntos`) y `/remitos`
   (`drive`). Drive se consulta sólo para la carpeta de las OC que se miran:
   ahí se encuentran el PDF de la OC y el presupuesto, que no tienen id guardado.
   La carpeta `{fecha} | {proveedor}` la comparten las OC del mismo proveedor y
   día: lo que no se puede atribuir a una OC se muestra aparte.

   La pantalla es para 0000 y para quien tenga el permiso `archivo`. */

(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => escHtml(s == null ? '' : String(s));

  const NOMBRE_TIPO = { oc: 'OC', presupuesto: 'Presupuesto', factura: 'Factura', remito: 'Remito', otro: 'Otro', planilla: 'Planilla', cotizado: 'Cotizado' };
  // Lo que tiene que tener una OC, en el orden en que se muestra.
  const DOCS = [['oc', 'OC'], ['presupuesto', 'Presupuesto'], ['factura', 'Factura'], ['remito', 'Remito']];
  const DIMS = { mes: 'Por mes', obra: 'Por obra', prov: 'Por proveedor' };
  const ICONO_DIM = { obra: 'building', prov: 'store' };
  // Estados en los que la OC no tiene PDF emitido o ya no espera factura ni remito.
  const SIN_PDF = ['pendiente', 'rechazada', 'cancelada'];
  const CERRADA = ['anulada', 'pendiente', 'rechazada', 'cancelada'];
  const PAGINA = 100;
  const KEY_DIM = 'vimeco_archivo_dim';

  let historial = {};   // histKey → registro de /historial
  let remitosOC = {};   // nroOC → [remitos]
  let ocs = new Map();  // oc:{histKey} → { id, key, nro, obra, prov, ts, estado, h, folder, docs, extras }
  let porCarpeta = new Map(); // folderId de Drive → [id de OC]
  let docsReg = new Map();    // id de doc → doc (para los clicks)
  let st = { v: 'mes', f: '', oc: '', orden: 'fecha', inc: false };
  let vista = { f: '', oc: '' };
  let limite = PAGINA;
  const ancho = window.matchMedia('(min-width: 960px)');

  let sesion = {};
  try { sesion = JSON.parse(localStorage.getItem('vimeco_session')) || {}; } catch (_) {}
  const codigo = sessionStorage.getItem('responsable_code') || sesion.codigo;
  const nombreUsuario = sessionStorage.getItem('responsable_name') || sesion.nombre;
  if (!codigo || !nombreUsuario) { location.href = 'index.html'; return; }
  sessionStorage.setItem('responsable_code', codigo);
  sessionStorage.setItem('responsable_name', nombreUsuario);
  $('hdr-name').textContent = nombreUsuario;

  function estado(html) {
    $('ar-estado').innerHTML = html;
    $('ar-estado').classList.remove('hidden');
  }

  async function puedeVer() {
    if (codigo === '0000') return true;
    try { const u = await getUsuario(codigo); return !!(u && u.archivo); } catch (_) { return false; }
  }

  // ---- Formato ----

  function tile(a) {
    const m = a.mime || '', n = (a.nombre || '').toLowerCase();
    if (m === 'application/pdf' || n.endsWith('.pdf')) return 'PDF';
    if (m.startsWith('image/') || /\.(jpe?g|png|webp|heic)$/.test(n)) return 'IMG';
    if (/sheet|excel|csv/.test(m) || /\.(xlsx?|csv)$/.test(n)) return 'XLS';
    if (/word|document/.test(m) || /\.docx?$/.test(n)) return 'DOC';
    const ext = (n.match(/\.([a-z0-9]{1,4})$/) || [])[1];
    return ext ? ext.toUpperCase() : '—';
  }

  function fmtPeso(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return Math.round(n / 1024) + ' KB';
    return (n / 1048576).toFixed(n < 10485760 ? 1 : 0).replace('.', ',') + ' MB';
  }

  const montoOC = o => {
    const t = Number(o.h.total) || 0;
    return t ? (o.h.moneda === 'USD' ? 'US$ ' : '$ ') + t.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
  };
  const diaMes = ts => fecha(ts).slice(0, 5);
  const fecha = ts => ts ? new Date(ts).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
  const claveMes = ts => { const d = new Date(ts || 0); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
  const nombreMes = k => {
    const [y, m] = k.split('-');
    const s = new Date(+y, +m - 1, 1).toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
    return s.charAt(0).toUpperCase() + s.slice(1);
  };
  const plural = (n, uno, varios) => n + ' ' + (n === 1 ? uno : varios);

  function resaltar(s, q) {
    s = String(s || '');
    if (!q) return esc(s);
    const i = s.toLowerCase().indexOf(q);
    return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<mark class="ar-hl">' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length));
  }

  // Qué es un archivo de la carpeta, por el prefijo que le ponen al subirlo
  // (nombreArchivoDrive en ui.js) y el nombre del PDF de la OC.
  function tipoPorNombre(n) {
    if (/^OC_/.test(n)) return 'oc';
    if (/^Factura\b/i.test(n)) return 'factura';
    if (/^Remito\b/i.test(n)) return 'remito';
    if (/^Presupuesto\b/i.test(n)) return 'presupuesto';
    if (/\.(xlsx?|csv)$/i.test(n)) return 'planilla';
    return 'otro';
  }

  const idDeLink = url => (String(url || '').match(/\/d\/([\w-]{10,})/) || [])[1] || '';

  // ---- Modelo: de /historial y /remitos a carpetas ----

  function armar() {
    ocs = new Map(); porCarpeta = new Map(); docsReg = new Map();
    Object.entries(historial).forEach(([key, h]) => {
      if (!h || !h.nroOC) return;
      const p = h._payload || {};
      const o = {
        id: 'oc:' + key, key, h,
        nro: h.nroOC,
        obra: h.obra || p.obra || '',
        prov: (h.proveedor && h.proveedor.nombre) || (p.proveedor && p.proveedor.nombre) || '',
        ts: h.timestamp || 0,
        estado: h.estado || '',
        folder: h.drive_folder_obras_id || h.drive_folder_proveedores_id || h.drive_folder_id || '',
        docs: [], extras: []
      };
      // OC de prueba (obra o proveedor «X», como esObraPrueba en driveBackup.js): no son compras.
      if (o.obra.trim().toLowerCase() === 'x' || o.prov.trim().toLowerCase() === 'x') return;
      if (o.folder) {
        if (!porCarpeta.has(o.folder)) porCarpeta.set(o.folder, []);
        porCarpeta.get(o.folder).push(o.id);
      }
      let n = 0;
      const doc = d => { d.id = d.fileId || key + '_' + (n++); d.ocId = o.id; o.docs.push(d); docsReg.set(d.id, d); };

      if (o.folder && !SIN_PDF.includes(o.estado))
        doc({ tipo: 'oc', nombre: 'OC ' + o.nro + '.pdf', prefijo: 'OC_' + o.nro + '_', folderId: o.folder, ts: o.ts, mime: 'application/pdf', porNombre: true });
      const fuente = idDeLink(h.fuenteUrl);
      if (fuente) doc({ tipo: 'presupuesto', nombre: 'Presupuesto', fileId: fuente, ts: o.ts, esFuente: true });
      Object.entries(h.adjuntos || {}).forEach(([adjKey, a]) => {
        if (!a || !a.nombre) return;
        doc({ tipo: a.tipo === 'factura' ? 'factura' : tipoPorNombre(a.nombre) === 'oc' ? 'otro' : tipoPorNombre(a.nombre),
          nombre: a.nombre, ts: a.ts, por: a.por, fileId: a.fileId || null, folderId: a.folderId || o.folder, adjKey });
      });
      (remitosOC[h.nroOC] || []).forEach(r => {
        const d = r.drive || {};
        const tiene = d.fileId || (d.folderId && d.archivo);
        doc({ tipo: 'remito', nombre: d.archivo || ('Remito ' + (r.nro || '')), ts: r.timestamp, por: r.recibidoPor && r.recibidoPor.nombre,
          fileId: d.fileId || null, folderId: d.folderId || null, sinArchivo: !tiene, remKey: r.key, nroRem: r.nro });
      });
      if (_carpetas.has(o.folder) && _carpetas.get(o.folder).files) completarDocs(o, _carpetas.get(o.folder).files);
      docsCotizacion(o);
      ocs.set(o.id, o);
    });
    // Con la carpeta ya listada, se reparten los archivos sin dueño.
    ocs.forEach(o => { if (_carpetas.has(o.folder) && _carpetas.get(o.folder).files) repartir(o, _carpetas.get(o.folder).files); });
    ocs.forEach(o => o.docs.sort((a, b) => (b.ts || 0) - (a.ts || 0)));
  }

  const docsDe = (o, t) => o.docs.filter(a => a.tipo === t && !a.noEsta);
  const archivosDe = o => o.docs.filter(a => !a.noEsta && !a.sinArchivo);
  // Incompleta = le falta la factura o el remito: lo que llega después de
  // emitir. Las anuladas o sin emitir no esperan nada.
  const incompleta = o => !CERRADA.includes(o.estado) && (!docsDe(o, 'factura').length || !docsDe(o, 'remito').length);

  // ---- Drive: la carpeta de cada OC ----

  // Una carpeta que no se pudo listar queda marcada (`error`) y no se vuelve a
  // pedir hasta recargar: sin eso, cada repintado la reintentaría.
  const _carpetas = new Map();   // folderId → { prom, files, error }
  function listarCarpeta(folderId) {
    let c = _carpetas.get(folderId);
    if (!c) {
      c = { files: null, error: false };
      c.prom = listDriveFolderFiles(folderId)
        .then(files => { c.files = files; return files; })
        .catch(e => { c.error = true; throw e; });
      _carpetas.set(folderId, c);
    }
    return c.prom;
  }

  // Completa lo que Firebase no sabe: el id del PDF y de los archivos viejos
  // (sólo nombre y carpeta), el tamaño y el tipo.
  function completarDocs(o, files) {
    o.docs.forEach(d => {
      let f = null;
      if (d.porNombre) {
        f = files.filter(x => x.name.startsWith(d.prefijo)).sort((a, b) => String(b.createdTime).localeCompare(String(a.createdTime)))[0] || null;
        d.noEsta = !f;
      } else if (d.fileId) f = files.find(x => x.id === d.fileId) || null;
      else if (!d.sinArchivo && d.folderId === o.folder) f = files.find(x => x.name === d.nombre) || null;
      if (!f) return;
      d.fileId = d.fileId || f.id;
      d.nombre = f.name; d.size = Number(f.size) || d.size; d.mime = f.mimeType || d.mime;
      if (!d.ts && f.createdTime) d.ts = Date.parse(f.createdTime);
      docsReg.set(d.fileId, d);
    });
  }

  // Lo que hay en la carpeta y no es de ninguna OC conocida. Si el nombre trae
  // el número de una OC de la carpeta, es de esa. Si no, y la carpeta es sólo
  // de esta OC, es suyo; si la comparte, no se muestra entre sus archivos: va
  // aparte (`extras`), plegado, para asignárselo a mano.
  function repartir(o, files) {
    const otras = (porCarpeta.get(o.folder) || []).filter(id => id !== o.id).map(id => ocs.get(id)).filter(Boolean);
    const conocidos = new Set();
    [o, ...otras].forEach(x => x.docs.forEach(d => { if (d.fileId) conocidos.add(d.fileId); }));
    // Las planillas «Entregas - OC …» que sube Remitos no se listan: acá se
    // arman al momento con la tarjeta de entrega (siempre al día).
    const sueltos = files.filter(f => !conocidos.has(f.id) && !/^OC_/.test(f.name) && !f.name.startsWith('_') && !/^Entregas - OC /.test(f.name));
    o.extras = [];
    o.compartida = otras.map(x => x.nro);
    sueltos.forEach(f => {
      const d = { id: f.id, fileId: f.id, ocId: o.id, tipo: tipoPorNombre(f.name), nombre: f.name, size: Number(f.size) || 0,
        mime: f.mimeType, ts: Date.parse(f.createdTime) || 0, folderId: o.folder, deDrive: true };
      docsReg.set(d.id, d);
      const duenio = [o, ...otras].find(x => x.nro && f.name.includes(x.nro));
      if (duenio) { if (duenio === o) o.docs.push(d); }
      else if (otras.length) o.extras.push(d);
      else o.docs.push(d);
    });
  }

  // Lista la carpeta de las OC que se ven y vuelve a pintar cuando llegan.
  let _pendientes = [], _activas = 0, _repintar = 0;
  function pedirCarpetas(lista) {
    lista.forEach(o => { if (o.folder && !_carpetas.has(o.folder) && !_pendientes.includes(o)) _pendientes.push(o); });
    while (_activas < 3 && _pendientes.length) {
      const o = _pendientes.shift();
      if (_carpetas.has(o.folder)) continue;
      _activas++;
      listarCarpeta(o.folder).then(files => anotarFuentes(o.folder, files)).catch(e => console.warn('listarCarpeta:', e)).finally(() => {
        _activas--;
        repintarPronto();
        pedirCarpetas([]);
      });
    }
  }
  // A lo sumo un repintado cada 400 ms, aunque las carpetas lleguen seguidas.
  function repintarPronto() {
    if (_repintar) return;
    _repintar = setTimeout(() => { _repintar = 0; armar(); pintar(true); }, 400);
  }

  // ---- Presupuestos sin link ----
  // Hasta v326 la OC emitida subía el presupuesto a Drive pero no guardaba su
  // link (`fuenteUrl`): sólo lo hacía el pedido de autorización. Al listar una
  // carpeta se le anota a cada OC sin link el «Presupuesto - …» que le toca.
  // Si la carpeta es sólo suya, el más viejo; si la comparte (mismo proveedor y
  // día), el que se subió en los 30 minutos siguientes a emitirla y no le
  // puede tocar a otra. Si no hay forma de saberlo, queda sin anotar.
  const VENTANA_FUENTE = 30 * 60000;
  function anotarFuentes(folderId, files) {
    const del = (porCarpeta.get(folderId) || []).map(id => ocs.get(id)).filter(Boolean);
    const usados = new Set(del.map(o => idDeLink(o.h.fuenteUrl)).filter(Boolean));
    const pres = files.filter(f => /^Presupuesto\b/i.test(f.name) && !usados.has(f.id))
      .map(f => ({ f, t: Date.parse(f.createdTime) || 0 })).sort((a, b) => a.t - b.t);
    const cerca = (o, x) => x.t >= o.ts - 120000 && x.t <= o.ts + VENTANA_FUENTE;
    del.filter(o => !o.h.fuenteUrl).forEach(o => {
      const x = del.length === 1 ? pres[0]
        : pres.find(x => cerca(o, x) && !del.some(y => y !== o && cerca(y, x)));
      if (!x) return;
      pres.splice(pres.indexOf(x), 1);
      o.h.fuenteUrl = `https://drive.google.com/file/d/${x.f.id}/view`;
      patchHistorialEntry(o.key, { fuenteUrl: o.h.fuenteUrl }).catch(e => console.warn('fuenteUrl ' + o.nro + ':', e));
    });
  }

  // Una sola vez (marca en /drive_config/fuentesAnotadas): recorre las carpetas
  // de todas las OC sin link, de a dos y sin apuro, para anotar las viejas sin
  // esperar a que alguien las abra. Si alguna carpeta falla, no se marca y se
  // reintenta en la próxima entrada.
  async function anotarFuentesViejas() {
    const URL_MARCA = FIREBASE_CONFIG.databaseURL + '/drive_config/fuentesAnotadas.json';
    try { if (await (await fetch(URL_MARCA)).json()) return; } catch (_) { return; }
    const carpetas = [...new Set([...ocs.values()].filter(o => o.folder && !o.h.fuenteUrl).map(o => o.folder))];
    let fallas = 0;
    const uno = async () => {
      for (let fid; (fid = carpetas.shift());) {
        try { anotarFuentes(fid, await listarCarpeta(fid)); } catch (_) { fallas++; }
        repintarPronto();
      }
    };
    await Promise.all([uno(), uno()]);
    if (fallas) console.warn(`Archivo: ${fallas} carpetas sin listar; los presupuestos se buscan de nuevo la próxima vez.`);
    else fetch(URL_MARCA, { method: 'PUT', body: JSON.stringify(Date.now()) }).catch(() => {});
  }

  function claveOC(o, v) {
    if (v === 'mes')  return claveMes(o.ts);
    if (v === 'obra') return o.obra || 'Sin obra';
    return o.prov || 'Sin proveedor';
  }
  const nombreCarpeta = (k, v) => v === 'mes' ? nombreMes(k) : k;

  // Carpetas de nivel 1: [clave, [ocs]]
  function carpetas(v) {
    const m = new Map();
    ocs.forEach(o => { const k = claveOC(o, v); if (!m.has(k)) m.set(k, []); m.get(k).push(o); });
    const out = [...m.entries()];
    if (v === 'mes') out.sort((a, b) => b[0].localeCompare(a[0]));
    else out.sort((a, b) => (a[0].startsWith('Sin ') - b[0].startsWith('Sin ')) || a[0].localeCompare(b[0], 'es'));
    return out;
  }

  // ---- La comparativa de la que salió la OC (Cotizaciones) ----
  // La OC guarda `cotizacionId`; la comparativa se pide al abrir la OC y queda
  // en memoria. Sus presupuestos van aparte de los archivos de la OC (no son
  // «el presupuesto» ni cuentan como faltantes) y el informe se arma en PDF.

  const _cots = new Map();   // id → { listo, data, error }
  function pedirCotizacion(id) {
    if (_cots.has(id)) return;
    const c = { listo: false, data: null, error: false };
    _cots.set(id, c);
    getCotizacion(id)
      .then(d => { c.data = d; }, e => { console.warn('getCotizacion:', e); c.error = true; })
      .finally(() => { c.listo = true; armar(); pintar(true); });
  }

  // Sin el código de proveedor del principio («2448 CARIGNANI…»), como en Cotizaciones.
  const nombreCotizado = p => String((p.lectura && p.lectura.proveedor) || p.nombre || 'Presupuesto').replace(/^\d+\s*[-–]?\s+/, '');

  function docsCotizacion(o) {
    o.cotDocs = [];
    const c = o.h.cotizacionId && _cots.get(o.h.cotizacionId);
    o.cot = (c && c.data) || null;
    if (!o.cot) return;
    const cot = o.cot;
    const elegido = cot.oc && cot.oc.nroOC === o.nro ? cot.oc.pid : null;
    Object.entries(cot.presupuestos || {})
      .sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0))
      .forEach(([pid, p]) => {
        if (!p || !p.fileId) return;
        const total = p.lectura && p.lectura.total_documento;
        const d = { id: 'cot_' + pid, fileId: p.fileId, ocId: o.id, tipo: 'cotizado', nombre: nombreCotizado(p),
          etiqueta: pid === elegido ? 'Elegido' : 'Cotizado', mime: p.mime, size: p.size, ts: p.ts,
          detalle: total ? '$ ' + Number(total).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '' };
        o.cotDocs.push(d);
        docsReg.set(d.id, d);
      });
    // El elegido, primero.
    o.cotDocs.sort((a, b) => (b.etiqueta === 'Elegido') - (a.etiqueta === 'Elegido'));
  }

  // El cuadro, si se puede armar: hace falta que sigan todos los presupuestos comparados.
  function cuadroArmable(cot) {
    const c = cot.comparacion;
    if (!c || !Array.isArray(c.pids) || c.pids.length < 2) return null;
    if (c.pids.some(pid => !(cot.presupuestos && cot.presupuestos[pid] && cot.presupuestos[pid].lectura))) return null;
    try { return cuadroDeCotizacion(cot).q; } catch (e) { console.warn('cuadroDeCotizacion:', e); return null; }
  }

  function cotizacionOC(o) {
    const id = o.h.cotizacionId;
    if (!id) return '';
    pedirCotizacion(id);
    const c = _cots.get(id);
    const caja = (t, h) => `<div class="ar-lbl">Cotización<i>${esc(t)}</i></div><div class="ar-rows">${h}</div>`;
    if (!c.listo) return caja('', filaCk(false, 'Comparativa', notaCk('Buscándola…')));
    if (!o.cot) return caja('', filaCk(false, 'Comparativa', notaCk(c.error
      ? 'No se pudo traer la comparativa de la que salió esta OC.' : 'La comparativa de la que salió esta OC se borró de Cotizaciones.')));
    const cot = o.cot;
    const q = cuadroArmable(cot);
    let h = '';
    if (q) {
      const cta = q.justa || q.amplia;
      const sub = [plural(q.pids.length, 'presupuesto comparado', 'presupuestos comparados'),
        cta && cta.mejor ? 'más barato: ' + nombreCotizado(cot.presupuestos[cta.mejor]) : '',
        cot.comparacion.ts ? 'el ' + fecha(cot.comparacion.ts) : ''].filter(Boolean).join(' · ');
      // «Abrir» lleva a Cotizaciones, que por ahora es sólo para 0000.
      h += filaCk(true, 'Informe de la comparativa', notaCk(sub),
        '<button type="button" class="ar-lk" data-cot-pdf title="Ver el informe de la comparativa en PDF">Ver</button>' +
        (codigo === '0000' ? `<a class="ar-lk" href="cotizaciones.html?c=${encodeURIComponent(cot.id)}" title="Abrir en Cotizaciones">Abrir</a>` : ''));
    }
    if (o.cotDocs.length) h += filaCk(true, o.cotDocs.length > 1 ? 'Presupuestos cotizados' : 'Presupuesto cotizado', o.cotDocs.map(a =>
      `<button type="button" class="ar-ck-f" data-id="${esc(a.id)}" title="${esc(a.nombre)}"><span>${esc(a.nombre)}</span><small>${a.etiqueta === 'Elegido' ? '<b class="ar-eleg">Elegido</b> ' : ''}${esc(a.detalle)}</small></button>`).join(''));
    return h ? caja(cot.titulo || '', h) : '';
  }

  // El informe se arma al momento con lo guardado (no está en Drive). Lo cotizado
  // en dólares se pasa con el oficial guardado en la OC.
  function verCotizacion() {
    const o = ocs.get(vista.oc);
    if (!o || !o.cot) return;
    const nombre = nombreCotizacionPdf(o.cot);
    const r = o.h.cotizacion && o.h.cotizacion.oficial;
    const tc = (r && (r.venta || r.compra)) || null;
    abrirArchivo({
      tipo: 'informe', nombre,
      generar: async () => ({ blob: await cotizacionPdf(o.cot, { nroOC: o.nro, tc }), nombre, mime: 'application/pdf' })
    });
  }

  // ---- Navegación ----

  function url(s) {
    const p = new URLSearchParams();
    p.set('v', s.v);
    if (s.f)  p.set('f', s.f);
    if (s.oc) p.set('oc', s.oc);
    return 'archivo.html?' + p.toString();
  }
  function ir(cambios) {
    st = { ...st, ...cambios };
    if ('f' in cambios && !('orden' in cambios)) { st.orden = 'fecha'; limite = PAGINA; }
    try { localStorage.setItem(KEY_DIM, st.v); } catch (_) {}
    history.pushState({ archivo: 1 }, '', url(st));
    pintar();
    window.scrollTo(0, 0);
  }
  function leerUrl() {
    const p = new URLSearchParams(location.search);
    let v = p.get('v');
    if (!DIMS[v]) { try { v = localStorage.getItem(KEY_DIM); } catch (_) { v = ''; } }
    st.v = DIMS[v] ? v : 'mes';
    st.f = p.get('f') || '';
    st.oc = p.get('oc') || '';
    // Link a una OC (`?nro=0007-00000382`): se abre en su lugar del árbol.
    const nro = p.get('nro');
    if (nro) {
      const o = ocs.get('oc:' + nro.replace(/-/g, ''));
      if (o) { st.oc = o.id; st.f = claveOC(o, st.v); }
      history.replaceState(null, '', url(st));
    }
  }

  // ---- Pintar ----

  // `suave`: repintar con datos nuevos (llegó una carpeta de Drive) sin mover
  // las columnas.
  function pintar(suave) {
    const q = $('ar-q').value.trim().toLowerCase();
    $('ar-dim').querySelectorAll('[data-dim]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.dim === st.v)));
    $('ar-inc').setAttribute('aria-pressed', String(st.inc));
    $('ar-cols').classList.toggle('hidden', !!q);
    $('ar-res').classList.toggle('hidden', !q);
    if (q) { $('ar-cuerpo').dataset.nivel = '1'; pintarBusqueda(q); barra.armar(); return; }

    if (st.oc && !ocs.has(st.oc)) st.oc = '';
    // Con «Incompletas», la carpeta abierta se queda aunque ya no le falte nada.
    const lista1 = carpetas(st.v).map(([k, l]) => [k, st.inc ? l.filter(incompleta) : l]).filter(([k, l]) => l.length || k === st.f);
    if (st.f && !lista1.some(([k]) => k === st.f)) { st.f = ''; st.oc = ''; }
    // En la compu siempre hay una carpeta abierta: la primera.
    const f = st.f || (ancho.matches ? (lista1[0] || [''])[0] : '');

    const cols = ['ar-c1', 'ar-c2', 'ar-c3'];
    const scroll = suave && ancho.matches ? cols.map(id => $(id).scrollTop) : null;
    // La OC que se estaba viendo sin elegirla se queda, aunque al llegar datos cambie cuál es la primera.
    const lf = f ? listaDe(f) : [];
    const sigue = suave && vista.f === f && lf.some(o => o.id === vista.oc) ? vista.oc : '';
    vista = { f, oc: st.oc || (ancho.matches ? sigue || (lf[0] || {}).id || '' : '') };
    // Primero la carpeta de Drive de la OC abierta; después, las del listado.
    if (vista.oc) pedirCarpetas([ocs.get(vista.oc)]);
    $('ar-cuerpo').dataset.nivel = st.oc ? '3' : st.f ? '2' : '1';
    const letras = [];
    $('ar-c1').innerHTML = nivel1(lista1, f, letras);
    $('ar-c2').innerHTML = f ? nivel2(f, lf) : '';
    $('ar-c3').innerHTML = vista.oc ? nivel3(vista.oc) : '';
    if (scroll) cols.forEach((id, i) => { $(id).scrollTop = scroll[i]; });
    else if (ancho.matches) {
      // Lo abierto (desde la búsqueda, un link o al cambiar de vista) puede
      // quedar fuera de la columna: se la corre hasta mostrarlo.
      aLaVista($('ar-c1'), $('ar-c1').querySelector('.ar-fd[aria-current="true"]'));
      aLaVista($('ar-c2'), $('ar-c2').querySelector('.ar-r[aria-current="true"]'));
    }
    barra.poner(letras, l => $('ar-c1').querySelector(`.ar-fd[data-ini="${l}"]`));
  }

  // En la compu cada columna es posicionada: el offsetTop de lo de adentro es
  // contra la columna.
  function aLaVista(col, el) {
    if (!el) return;
    const top = el.offsetTop, alto = el.offsetHeight;
    if (top < col.scrollTop || top + alto > col.scrollTop + col.clientHeight)
      col.scrollTop = top - (col.clientHeight - alto) / 2;
  }

  // Por proveedor, la barra de letras (js/barraLetras.js) hace de barra de
  // desplazamiento: cada inicial marca su primera carpeta (`data-ini`).
  function nivel1(lista, f, letras) {
    const ini = st.v === 'prov' ? k => {
      if (k === 'Sin proveedor') return '';
      const c = letraDe(k);
      if (letras.includes(c)) return '';
      letras.push(c);
      return ` data-ini="${c}"`;
    } : () => '';
    const que = st.inc ? ['OC incompleta', 'OC incompletas'] : ['OC', 'OC'];
    const fila = (k, nombre, n) => `<button type="button" class="ar-fd" data-f="${esc(k)}"${ini(k)} aria-current="${k === f}"><b>${esc(nombre)}</b><small aria-label="${esc(plural(n, que[0], que[1]))}">${n}</small></button>`;
    const caja = filas => `<div class="ar-rows">${filas.join('')}</div>`;
    if (!lista.length) return `<div class="ar-ph">${st.inc ? 'No hay OC incompletas.' : 'Todavía no hay OC.'}</div>`;
    if (st.v !== 'mes') return caja(lista.map(([k, l]) => fila(k, k, l.length)));
    return [...new Set(lista.map(([k]) => k.slice(0, 4)))].map(anio => `<div class="ar-lbl">${anio}</div>` +
      caja(lista.filter(([k]) => k.startsWith(anio)).map(([k, l]) => fila(k, nombreMes(k).split(' ')[0], l.length)))).join('');
  }

  function ordenar(l) {
    const r = l.slice();
    if (st.orden === 'nro') r.sort((a, b) => String(b.nro).localeCompare(String(a.nro), 'es', { numeric: true }));
    else if (st.orden === 'obra') r.sort((a, b) => (a.obra || '').localeCompare(b.obra || '', 'es') || b.ts - a.ts);
    else if (st.orden === 'prov') r.sort((a, b) => (a.prov || '').localeCompare(b.prov || '', 'es') || b.ts - a.ts);
    else r.sort((a, b) => b.ts - a.ts);
    return r;
  }

  // Las OC de una carpeta que se ven, en orden.
  const listaDe = f => ordenar([...ocs.values()].filter(o => claveOC(o, st.v) === f && (!st.inc || incompleta(o))));

  // En las listas, un ícono por documento: con color si está, punteado si falta.
  // Las anuladas o sin emitir no esperan nada: llevan su estado en palabras.
  const ICONO_DOC = { oc: 'fileCheck', presupuesto: 'calc', factura: 'receipt', remito: 'truck' };
  function aviso(o) {
    if (CERRADA.includes(o.estado)) return `<span class="ar-av ${o.estado === 'pendiente' ? '' : 'ar-av--no'}">${esc(o.estado.charAt(0).toUpperCase() + o.estado.slice(1))}</span>`;
    // El PDF de la OC y algunos presupuestos se conocen recién al listar la carpeta de Drive.
    const c = o.folder && _carpetas.get(o.folder), duda = !o.folder || (c && c.files) ? '' : c && c.error ? 'no se pudo mirar en Drive' : 'buscándolo en Drive';
    const est = DOCS.map(([t, n]) => [t, n, docsDe(o, t).length > 0]);
    const txt = est.map(([t, n, si]) => n + ': ' + (si ? 'está' : (t === 'oc' || t === 'presupuesto') && duda || 'falta')).join(' · ');
    return `<span class="ar-docs" role="img" title="${txt}" aria-label="${txt}">${est.map(([t, , si]) => `<i class="${t}${si ? ' on' : ''}">${icSvg(ICONO_DOC[t])}</i>`).join('')}</span>`;
  }
  const etiquetaEstado = o => CERRADA.includes(o.estado)
    ? `<span class="ar-est ${o.estado === 'pendiente' ? 'ar-est--pend' : ''}">${esc(o.estado.charAt(0).toUpperCase() + o.estado.slice(1))}</span>` : '';
  // Sólo en la cabecera de la OC, en vez de «Pendiente»: a quién se le pidió la firma.
  function etiquetaAutorizacion(o) {
    const a = o.h.autorizacion, quien = a && a.solicitadoA && a.solicitadoA.nombre;
    return `<span class="ar-est ar-est--pend">Esperando autorización${quien ? ' de ' + esc(quien) : ''}</span>`;
  }

  function nivel2(f, l) {
    // La otra dimensión es la que distingue a una OC de otra en esta carpeta.
    const otra = st.v === 'prov' ? 'obra' : 'prov';
    const opciones = [['fecha', 'Por fecha'], ['nro', 'Por N°'], [otra, DIMS[otra]]];
    const vis = l.slice(0, limite);
    pedirCarpetas(vis);
    return `<div class="ar-fh"><h2>${esc(nombreCarpeta(f, st.v))}</h2>
        <select class="ar-ord" id="ar-ord" aria-label="Ordenar">${opciones.map(([k, n]) =>
          `<option value="${k}"${k === st.orden ? ' selected' : ''}>${n}</option>`).join('')}</select></div>
      ${st.v === 'obra' ? entregaObra(f) : ''}
      ${vis.length ? `<div class="ar-rows">` + vis.map(o => `<button type="button" class="ar-r" data-oc="${esc(o.id)}" aria-current="${o.id === vista.oc}">
          <span class="ar-r-tx"><b>${esc(otra === 'obra' ? o.obra || 'Sin obra' : o.prov || 'Sin proveedor')}</b>
            <span class="ar-r-l2"><small>${esc(o.nro)} · ${st.v === 'mes' ? diaMes(o.ts) : fecha(o.ts)}</small></span></span>${aviso(o)}</button>`).join('') + `</div>`
        : `<div class="ar-ph">No hay OC incompletas en esta carpeta.</div>`}
      ${l.length > limite ? `<button type="button" class="ar-mas" id="ar-mas">Ver ${Math.min(PAGINA, l.length - limite)} más</button>` : ''}`;
  }

  // ---- Entregas: qué llegó y qué falta (PDF para mirar, Excel para trabajar) ----

  const todosRemitos = () => [].concat(...Object.values(remitosOC));
  // Las OC de una obra que esperan entregas (las mismas que lista Remitos): las
  // anuladas, sólo si ya tienen remitos.
  const ocsDeObra = f => [...ocs.values()].filter(o => (o.obra || 'Sin obra') === f && !SIN_PDF.includes(o.estado) &&
    (o.estado !== 'anulada' || (remitosOC[o.nro] || []).length)).map(o => o.h);
  const esperaEntrega = o => (o.h.items || []).length && (!CERRADA.includes(o.estado) || (remitosOC[o.nro] || []).length);

  // `de`: de qué son los botones, de la OC abierta o de la obra de la carpeta.
  const botonesEntrega = de => `<button type="button" class="ar-lk" data-ent="pdf" data-de="${de}" title="Ver en PDF qué llegó y qué falta">Ver</button><button type="button" class="ar-lk" data-ent="xls" data-de="${de}" title="Descargar la planilla Excel">Excel</button>`;

  function textoEntrega(e) {
    const n = e.pedido.length, ok = e.pedido.filter((p, i) => e.recibido[i] >= p).length;
    return e.estado === 'completa' ? 'Llegó todo' : e.estado === 'sin' ? 'Todavía no llegó nada'
      : `Llegó el ${e.pct}% · ${n - ok === 1 ? 'falta' : 'faltan'} ${n - ok} de ${plural(n, 'renglón', 'renglones')}`;
  }

  function entregaObra(f) {
    if (typeof calcEntrega !== 'function') return '';
    const lista = ocsDeObra(f).filter(h => (h.items || []).length);
    if (!lista.length) return '';
    const es = lista.map(h => calcEntrega(h, remitosOC[h.nroOC] || []));
    const ped = es.reduce((s, e) => s + e.impPedido, 0), rec = es.reduce((s, e) => s + e.impRecib, 0);
    const pct = ped > 0 ? Math.round(rec / ped * 100) : Math.round(es.reduce((s, e) => s + e.pct, 0) / es.length);
    const pend = es.filter(e => e.estado !== 'completa').length;
    return `<div class="ar-ent"><span class="ar-r-tx"><b>Control de entregas · ${pct}%</b><small>${pend ? `${pend} de ${plural(lista.length, 'OC', 'OC')} ${pend === 1 ? 'espera' : 'esperan'} material` : lista.length === 1 ? 'La OC está entregada' : `Las ${lista.length} OC están entregadas`}</small></span>${botonesEntrega('obra')}</div>`;
  }

  // El PDF se arma con lo que ya está cargado (no baja nada de Drive) y se
  // abre en el visor; el Excel se descarga.
  async function verEntrega(tipo, de) {
    const o = de === 'oc' && ocs.get(vista.oc), f = vista.f;
    if (!o && (de === 'oc' || !f)) return;
    try {
      if (tipo === 'pdf') {
        const nombre = o ? nombreEntregasPdf.oc(o.h) : nombreEntregasPdf.obra(f);
        abrirArchivo({
          nombre,
          generar: async () => ({
            blob: o ? await entregasPdfOC(o.h, remitosOC[o.nro] || []) : await entregasPdfObra(f, ocsDeObra(f), todosRemitos()),
            nombre, mime: 'application/pdf'
          })
        });
      } else {
        const x = o ? await entregasExcelOC(o.h, remitosOC[o.nro] || []) : await entregasExcelObra(f, ocsDeObra(f), todosRemitos());
        descargar(x.blob, x.nombre);
      }
    } catch (e) {
      console.error('verEntrega:', e);
      toast('No se pudo armar el ' + (tipo === 'pdf' ? 'PDF' : 'Excel') + ' de entregas.', 'error');
    }
  }

  // Un renglón de la lista de control: tilde, título, lo que hay y la acción.
  const filaCk = (ok, titulo, cuerpo, acc) => `<div class="ar-ck"><i class="${ok ? 'ok' : ''}" aria-hidden="true">${ok ? icSvg('checkSm') : ''}</i><div class="ar-ck-tx"><b>${titulo}</b>${cuerpo}</div>${acc || ''}</div>`;
  const notaCk = t => `<small>${esc(t)}</small>`;
  // Cómo se nombra un archivo debajo de su tipo: sin extensión ni lo que ya dice el título.
  const nombreCorto = (a, o) => a.tipo === 'oc' ? 'N° ' + o.nro
    : String(a.nombre || 'Archivo').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/^(Presupuesto|Factura|Remito) - /, '');

  function nivel3(id) {
    const o = ocs.get(id);
    const c = o.folder && _carpetas.get(o.folder);
    const listada = !o.folder || (c && (c.files || c.error));
    const TITULO = { oc: ['Orden de compra', 'Orden de compra'], presupuesto: ['Presupuesto', 'Presupuestos'], factura: ['Factura', 'Facturas'], remito: ['Remito', 'Remitos'], otro: ['Otro archivo', 'Otros archivos'] };
    const archivos = ds => ds.map(a => a.sinArchivo
      ? `<div class="ar-ck-f ar-ck-f--sin"><span>${esc(nombreCorto(a, o))}</span><small>sin foto</small></div>`
      : `<button type="button" class="ar-ck-f" data-id="${esc(a.id)}" title="${esc([a.nombre, a.por].filter(Boolean).join(' · '))}"><span>${esc(nombreCorto(a, o))}</span><small>${diaMes(a.ts)}</small></button>`).join('');
    const cargar = t => `<button type="button" class="ar-lk" data-subir="${t}">Cargar</button>`;
    let h = DOCS.map(([t]) => {
      const ds = docsDe(o, t), titulo = TITULO[t][ds.length > 1 ? 1 : 0];
      if (ds.length) return filaCk(true, titulo, archivos(ds));
      if (t === 'oc') return filaCk(false, titulo, notaCk(SIN_PDF.includes(o.estado) ? 'Sin PDF: está ' + o.estado
        : o.folder ? 'El PDF no está en su carpeta de Drive' : 'Sin respaldo en Drive'));
      if (t === 'presupuesto') return listada ? filaCk(false, titulo, notaCk('Sin presupuesto'), cargar(t)) : filaCk(false, titulo, notaCk('Buscándolo en Drive…'));
      // Una OC anulada o sin emitir no espera factura ni remito.
      return CERRADA.includes(o.estado) ? '' : filaCk(false, titulo, notaCk('Falta'), cargar(t));
    }).join('');
    const resto = o.docs.filter(a => !a.noEsta && !DOCS.some(([t]) => t === a.tipo));
    if (resto.length) h += filaCk(true, TITULO.otro[resto.length > 1 ? 1 : 0], archivos(resto));
    if (esperaEntrega(o) && typeof calcEntrega === 'function') {
      const e = calcEntrega(o.h, remitosOC[o.nro] || []);
      h += filaCk(e.estado === 'completa', 'Entrega', notaCk(textoEntrega(e)), botonesEntrega('oc'));
    }
    // Lo de la carpeta compartida que no se sabe de qué OC es: plegado y fuera
    // de la lista, con la opción de asignarlo.
    const ext = o.extras && o.extras.length ? `<details class="ar-sinasig">
        <summary>${icSvg('info')}${plural(o.extras.length, 'archivo', 'archivos')} de la carpeta de Drive sin OC asignada</summary>
        <p class="ar-nota">La carpeta «${esc(fechaCarpeta(o))} | ${esc(o.prov || 'Sin proveedor')}» la comparte con ${o.compartida.length === 1 ? 'la OC' : 'las OC'} ${esc(o.compartida.join(', '))} y no se sabe de cuál es cada uno. Si alguno es de esta OC, asignáselo: pasa a su lista y deja de aparecer en las otras.</p>
        <div class="ar-rows">${o.extras.map(a => `<div class="ar-item">
          <button type="button" class="ar-ck-f" data-id="${esc(a.id)}"><span>${esc(a.nombre)}</span><small>${diaMes(a.ts)}</small></button>
          <button type="button" class="ar-lk" data-asignar="${esc(a.id)}">Es de esta OC</button></div>`).join('')}</div>
      </details>` : '';
    const est = o.estado === 'pendiente' ? etiquetaAutorizacion(o) : etiquetaEstado(o);
    const emitio = o.h.responsable && o.h.responsable.nombre;
    return `<div class="ar-oh"><h2>${esc(o.prov || 'Sin proveedor')}</h2><button type="button" class="ar-lk" data-ficha="1">Ver ficha</button>
        <p>OC ${esc(o.nro)} · ${esc(o.obra || 'Sin obra')}</p>
        <p>${esc([o.h.fecha || fecha(o.ts), montoOC(o), emitio && 'emitió ' + emitio].filter(Boolean).join(' · '))}</p>${est ? `<p>${est}</p>` : ''}</div>
      <div class="ar-rows">${h}</div>
      <div class="ar-pie"><button type="button" class="ar-lk" data-subir="elegir">${icSvg('plus')}Agregar otro archivo</button>
        ${o.folder ? `<a class="ar-lk" href="https://drive.google.com/drive/folders/${esc(o.folder)}" target="_blank" rel="noopener">${icSvg('drive')}Carpeta en Drive</a>` : ''}</div>
      ${cotizacionOC(o)}${ext}
      ${c && c.error ? `<p class="ar-nota">No se pudo mirar la carpeta en Drive: el PDF y el presupuesto pueden estar y no figurar.</p>` : ''}`;
  }

  // ---- Ficha de la OC ----
  // La misma del Historial (js/fichaOC.js), también para las pendientes: muestra
  // lo cargado, sin PDF.
  function abrirFicha() {
    const o = ocs.get(vista.oc);
    if (!o) return;
    const data = ocDataFromRecord(o.h);
    const resp = o.h.responsable && o.h.responsable.nombre ? `<span class="foc-chip">${esc(o.h.responsable.nombre)}</span>` : '';
    const todas = Object.values(historial).filter(h => h && h.nroOC).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    const cmp = checkOCHistorial(data, todas, o.h.timestamp);
    pintarFichaOC(data, estadoChipFicha(o.h) + resp, fichaInfoHtml(cmp.info) + comparacionHtml(cmp.cambios));
    $('modal-preview').classList.remove('hidden');
  }
  function cerrarFicha() {
    $('modal-preview').classList.add('hidden');
    $('preview-body').innerHTML = '';
  }
  const fichaAbierta = () => !$('modal-preview').classList.contains('hidden');

  // Día con el que se nombró la carpeta de Drive de la OC (UTC, como al emitirla).
  const fechaCarpeta = o => new Date(o.ts || Date.now()).toISOString().slice(0, 10);

  function textoOC(o) {
    return ['oc ' + o.nro, o.nro, o.prov, o.obra].join(' ').toLowerCase();
  }

  const articulosDe = o => [...new Set((o.h.items || []).map(it => it && it.desc).filter(Boolean))];

  function pintarBusqueda(q) {
    const terms = q.split(/\s+/).filter(Boolean);
    const hay = txt => terms.every(t => txt.includes(t));
    const t0 = terms[0];
    // Proveedores y obras que coinciden: llevan a su carpeta.
    const MAX_CARP = 6;
    const grupos = [['prov', 'Proveedores'], ['obra', 'Obras']]
      .map(([v, n]) => [v, n, carpetas(v).filter(([k]) => !k.startsWith('Sin ') && hay(k.toLowerCase()))])
      .filter(([, , l]) => l.length);
    let res = [];
    ocs.forEach(o => {
      const base = textoOC(o);
      if (hay(base)) { res.push({ o, files: [], arts: [] }); return; }
      const files = archivosDe(o).filter(a => hay(base + ' ' + (a.nombre || '').toLowerCase() + ' ' + (NOMBRE_TIPO[a.tipo] || '').toLowerCase()));
      const arts = articulosDe(o).filter(d => hay(base + ' ' + d.toLowerCase()));
      if (files.length || arts.length) res.push({ o, files, arts });
    });
    if (st.inc) res = res.filter(r => incompleta(r.o));
    res.sort((a, b) => b.o.ts - a.o.ts);
    if (!res.length && !grupos.length) {
      $('ar-res').innerHTML = `<div class="ar-vacio">${icSvg('search')}<span>No hay nada que coincida.</span></div>`;
      return;
    }
    const carps = grupos.map(([v, n, l]) => `<div class="ar-lbl">${n}<i>${l.length > MAX_CARP ? 'las primeras ' + MAX_CARP + ' de ' + l.length : ''}</i></div><div class="ar-rows">` +
      l.slice(0, MAX_CARP).map(([k, ls]) => `<button type="button" class="ar-r" data-ir-v="${v}" data-ir-f="${esc(k)}">
        <span class="ar-fd-ic">${icSvg(ICONO_DIM[v])}</span>
        <span class="ar-r-tx"><b>${resaltar(k, t0)}</b><small>${plural(ls.length, 'OC', 'OC')} · ${plural(ls.reduce((s, o) => s + archivosDe(o).length, 0), 'archivo', 'archivos')}</small></span>
        ${icSvg('chevron', 'ar-chev')}</button>`).join('') + `</div>`).join('');
    $('ar-res').innerHTML = carps + (res.length ? `<div class="ar-lbl">${plural(res.length, 'OC', 'OC')}</div><div class="ar-rows">` + res.slice(0, limite).map(({ o, files, arts }) => {
      const camino = nombreCarpeta(claveOC(o, st.v), st.v) + ' › OC ' + o.nro;
      const det = [...files.map(a => resaltar(a.nombre, t0)), ...arts.map(d => resaltar(d, t0))];
      return `<button type="button" class="ar-r" data-ir-oc="${esc(o.id)}">
        <span class="ar-r-n">${resaltar(o.nro, t0)}</span>
        <span class="ar-r-tx"><b>${resaltar(o.prov || '—', t0)}</b>
          <small>${det.length ? det.join(', ') : esc(camino) + (o.obra && st.v !== 'obra' ? ' · ' + resaltar(o.obra, t0) : '')}</small></span>
        ${aviso(o)}${icSvg('chevron', 'ar-chev')}</button>`;
    }).join('') + `</div>` : '') +
      (res.length > limite ? `<button type="button" class="ar-mas" id="ar-mas">Ver ${Math.min(PAGINA, res.length - limite)} más</button>` : '');
  }

  // ---- Asignar y borrar ----
  // Un archivo de la carpeta compartida pasa a ser de la OC abierta: se anota
  // como adjunto, igual que lo que se sube desde acá.
  async function asignar(id) {
    const o = ocs.get(vista.oc), a = docsReg.get(id);
    if (!o || !a || !a.fileId) return;
    const registro = { tipo: tipoPorNombre(a.nombre) === 'factura' ? 'factura' : 'otro', nombre: a.nombre,
      ts: a.ts || Date.now(), por: nombreUsuario, fileId: a.fileId, folderId: a.folderId || o.folder };
    try {
      await registrarAdjuntoOC(o.nro, registro);
    } catch (e) {
      console.error('asignar:', e);
      toast('No se pudo asignar el archivo. Revisá la conexión.', 'error');
      return;
    }
    o.h.adjuntos = o.h.adjuntos || {};
    o.h.adjuntos['local_' + Date.now()] = registro;
    armar(); pintar(true);
    toast('Listo: el archivo quedó en la OC ' + o.nro + '.', 'success');
  }

  // Se borra desde el visor. No el PDF de la OC (es su respaldo), ni lo cotizado
  // (es de Cotizaciones), ni lo de la carpeta compartida que puede ser de otra OC.
  const borrable = d => !!d && !d.generar && !d.sinArchivo && d.tipo !== 'oc' && d.tipo !== 'cotizado' &&
    !!(d.esFuente || d.adjKey || d.remKey || (d.deDrive && ocs.get(d.ocId) && ocs.get(d.ocId).docs.includes(d)));

  // El archivo va a la papelera de Drive (30 días para recuperarlo) y la OC deja
  // de nombrarlo. De un remito se borra sólo la foto: las cantidades siguen.
  async function borrar(d) {
    const o = ocs.get(d.ocId);
    if (!o || !borrable(d)) return;
    const ok = await showConfirm('Borrar archivo', `¿Borrar "${d.nombre}"?\n\n` + (d.remKey
      ? `Es la foto del remito ${d.nroRem || ''}: el remito y lo que llegó siguen cargados. Para borrar el remito entero, entrá en Remitos.`
      : `Es de la OC ${o.nro}: la OC sigue, pero sin este archivo.`) + '\n\nQueda 30 días en la papelera de Drive.',
      { boton: 'Borrar', tono: 'del', icono: 'trash' });
    if (!ok) return;
    try {
      // El adjunto cargado en esta visita tiene una clave local: la verdadera se pide.
      let clave = d.adjKey;
      if (clave && clave.startsWith('local_')) {
        const r = await fetch(`${FIREBASE_CONFIG.databaseURL}/historial/${o.key}/adjuntos.json`);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const x = Object.entries((await r.json()) || {}).find(([, a]) => a && (d.fileId ? a.fileId === d.fileId : a.nombre === d.nombre && a.ts === d.ts));
        clave = x ? x[0] : '';
      }
      // Los de antes guardan sólo el nombre y la carpeta: el id se busca. Si otra OC u otro
      // remito nombran el mismo archivo, acá sólo se lo suelta.
      const fid = d.fileId || (d.folderId ? await findFileInFolder(d.folderId, d.nombre) : null);
      const deOtro = fid && [...ocs.values()].some(x => [...x.docs, ...(x.cotDocs || [])].some(y => y !== d && y.fileId === fid && !y.deDrive));
      if (fid && !deOtro) await trashDriveFile(fid);
      if (d.esFuente) { await patchHistorialEntry(o.key, { fuenteUrl: null }); delete o.h.fuenteUrl; }
      if (d.adjKey) {
        if (clave) await patchHistorialEntry(o.key, { ['adjuntos/' + clave]: null });
        delete o.h.adjuntos[d.adjKey];
      }
      if (d.remKey) {
        await patchRemito(d.remKey, { drive: null });
        const r = (remitosOC[o.nro] || []).find(x => x.key === d.remKey);
        if (r) delete r.drive;
      }
      _carpetas.forEach(c => { if (c.files && !deOtro) c.files = c.files.filter(f => f.id !== fid); });
      armar(); pintar(true);
      toast('Archivo borrado.', 'success');
    } catch (e) {
      console.error('borrar:', e);
      toast('No se pudo borrar el archivo. Revisá la conexión y probá de nuevo.', 'error');
    }
  }

  // ---- Cargar en la OC abierta ----
  // Factura, remito, presupuesto u otro archivo sin salir de Archivo: la OC ya
  // está elegida. Cada cosa queda donde la deja su pantalla, así el resto de la
  // app la ve igual:
  //   factura     → `adjuntos` con tipo factura (como Facturas)
  //   remito      → `/remitos` con N°, fecha y cantidades (como Remitos), más el
  //                 resumen de entrega en la OC y las planillas de Drive
  //   presupuesto → `fuenteUrl` (como al pedir autorización)
  //   otro        → `adjuntos` (como Facturas)
  // Remitos tiene además la cola sin conexión y la lectura con IA, porque se
  // carga en obra; acá, si algo falla, la hoja queda abierta para reintentar.

  const CARGA = {
    factura: { n: 'Factura', ic: 'file', btn: 'Guardar factura' },
    remito: { n: 'Remito', ic: 'truck', btn: 'Guardar remito' },
    presupuesto: { n: 'Presupuesto', ic: 'calc', btn: 'Guardar presupuesto' },
    otro: { n: 'Otro', ic: 'clip', btn: 'Guardar archivo' }
  };
  const tactil = window.matchMedia('(pointer: coarse)');
  let carga = null;       // { oc, tipo, file, url, nro, fecha, obs, pedido, recib, pend, cant, drive, guardando, conHistoria }
  let _popPropio = false; // el history.back() de cerrar la hoja no tiene que repintar

  // Qué parece ser un archivo, por su nombre. Sin pistas no se elige: mejor
  // preguntar que rotular de factura algo que no lo es.
  function tipoSugerido(n) {
    if (/factura|\bfc\b|\bfac\b/i.test(n)) return 'factura';
    if (/remito/i.test(n)) return 'remito';
    if (/presupuesto|cotizaci/i.test(n)) return 'presupuesto';
    return '';
  }
  // Factura y remito no van en una OC que no los espera (anulada, sin autorizar…).
  const tipoCerrado = (o, t) => (t === 'factura' || t === 'remito') && CERRADA.includes(o.estado);

  const fmtCant = n => (parseFloat(n) || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 });
  // Para meter dentro de un input: sin separador de miles (como fmtInput en Remitos).
  const enInput = n => { const v = parseFloat(n) || 0; return v === 0 ? '0' : String(v); };
  const hoyISO = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  const metaDrive = o => ({
    drive_folder_obras_id: o.h.drive_folder_obras_id, drive_folder_proveedores_id: o.h.drive_folder_proveedores_id,
    drive_folder_id: o.h.drive_folder_id, obra: o.obra || 'Sin obra', fecha: fechaCarpeta(o),
    proveedor: o.prov || 'Sin proveedor', nroOC: o.nro
  });

  function abrirCarga(tipo, file) {
    const o = ocs.get(vista.oc);
    if (!o || carga) return;
    // Abierta sola por ser la primera: queda elegida, así sigue a la vista después de cargar.
    if (!st.oc) { st.f = vista.f; st.oc = o.id; history.replaceState({ archivo: 1 }, '', url(st)); }
    const e = calcEntrega(o.h, remitosOC[o.nro] || []);
    carga = {
      oc: o.id, tipo: tipo && !tipoCerrado(o, tipo) ? tipo : '', file: null, url: null,
      nro: '', fecha: hoyISO(), obs: '',
      pedido: e.pedido, recib: e.recibido, pend: e.pendiente, cant: e.pendiente.slice(),
      drive: null, guardando: false, conHistoria: false
    };
    $('ac-t').textContent = 'Cargar en la OC ' + o.nro;
    $('ac-sub').textContent = (o.prov || 'Sin proveedor') + ' · ' + (o.obra || 'Sin obra');
    $('ar-carga').classList.remove('hidden');
    document.body.classList.add('ac-abierta');
    // El botón Atrás del teléfono cierra la hoja, como el visor.
    try { history.pushState({ carga: 1, archivo: 1 }, ''); carga.conHistoria = true; } catch (_) {}
    if (file) ponerArchivo(file); else pintarCarga();
    $('ar-carga').querySelector('.ac-sheet').focus();
  }

  function cerrarCarga(sinHistoria) {
    const c = carga;
    if (!c || c.guardando) return;
    carga = null;
    if (c.url) URL.revokeObjectURL(c.url);
    $('ar-carga').classList.add('hidden');
    $('ac-rem').innerHTML = '';
    document.body.classList.remove('ac-abierta');
    if (c.conHistoria && !sinHistoria) { _popPropio = true; try { history.back(); } catch (_) { _popPropio = false; } }
  }

  function pintarCarga() {
    const c = carga, o = c && ocs.get(c.oc);
    if (!o) return;
    $('ac-tipos').innerHTML = Object.entries(CARGA).map(([t, d]) => {
      const cerrado = tipoCerrado(o, t);
      const n = t === 'otro' ? 0 : docsDe(o, t).length;
      const sub = cerrado ? 'OC ' + o.estado : t === 'otro' ? 'Cualquier archivo' : n ? 'Ya tiene ' + n : 'Falta';
      return `<button type="button" class="ac-tipo ac-tipo--${t}" data-ctipo="${t}" aria-pressed="${c.tipo === t}"${cerrado ? ' disabled' : ''}>
        ${icSvg(d.ic)}<b>${d.n}</b><small class="${!cerrado && t !== 'otro' && !n ? 'is-falta' : ''}">${esc(sub)}</small></button>`;
    }).join('');

    const items = o.h.items || [];
    const aviso = c.tipo === 'factura' && docsDe(o, 'factura').length ? 'Esta OC ya tiene factura. Si es otra (una parcial, una nota de crédito), cargala igual.'
      : c.tipo === 'presupuesto' && o.h.fuenteUrl ? 'Ya tiene presupuesto: el nuevo pasa a ser el de la OC y el anterior queda en su carpeta de Drive.'
      : c.tipo === 'remito' && !items.length ? 'La OC no tiene ítems cargados: el remito se guarda sin cantidades.'
      : c.tipo === 'remito' && c.pend.every(p => p <= 0) ? 'Ya llegó todo lo de esta OC. Si este remito es de más, poné lo que llegó igual.'
      : '';
    $('ac-aviso').innerHTML = aviso ? icSvg('info') + '<span>' + esc(aviso) + '</span>' : '';
    $('ac-aviso').classList.toggle('hidden', !aviso);

    const a = c.file;
    if (a) {
      const txt = tile({ mime: a.type, nombre: a.name });
      $('ac-arch').innerHTML = `<div class="ac-file">
          ${c.url ? `<img class="ac-prev" src="${c.url}" alt="">` : ''}
          <div class="ac-file-r">${c.url ? '' : `<span class="ar-tile">${txt}</span>`}
            <span class="ac-file-n"><b>${esc(a.name)}</b><small>${fmtPeso(a.size)}</small></span>
            <button type="button" class="ac-mini" data-cfile="1">Cambiar</button></div></div>`;
    } else {
      const t = tactil.matches;
      $('ac-arch').innerHTML = `<div class="ac-drop">
          <span class="ac-drop-ic">${icSvg(t ? 'camera' : 'inbox')}</span>
          <b>${t ? 'Sacá una foto o elegí el archivo' : 'Arrastrá el archivo acá'}</b>
          <small>${t ? 'La foto pasa por el escáner para que quede derecha.' : 'O elegilo de la compu: fotos, PDF, Word o Excel.'}</small>
          <div class="ac-drop-btns">${t ? `<button type="button" class="ac-btn ac-btn--tono" data-ccam="1">${icSvg('camera')}Sacar foto</button>` : ''}
            <button type="button" class="ac-btn" data-cfile="1">${icSvg('clip')}Elegir archivo</button></div></div>`;
    }

    // El formulario del remito se arma una vez por tipo elegido: repintarlo con
    // cada tecla haría perder el foco.
    const esRem = c.tipo === 'remito';
    $('ac-rem').classList.toggle('hidden', !esRem);
    if (!esRem) $('ac-rem').innerHTML = '';
    else if (!$('ac-rem').childElementCount) pintarRemito(o);
    marcarRemito();
  }

  function pintarRemito(o) {
    const c = carga, items = o.h.items || [];
    const stp = (d, i) => `<button type="button" class="ac-stp" data-cstep="${d}" data-i="${i}" aria-label="${d > 0 ? 'Uno más' : 'Uno menos'}">${icSvg(d > 0 ? 'plus' : 'minus')}</button>`;
    $('ac-rem').innerHTML = `<div class="ac-lbl">Datos del remito</div>
      <div class="ac-f2">
        <label class="ac-fld"><span>N° de remito</span><input type="text" id="ac-nro" class="ac-in" value="${esc(c.nro)}" autocomplete="off" placeholder="0001-00001234"></label>
        <label class="ac-fld"><span>Fecha</span><input type="date" id="ac-fecha" class="ac-in" value="${esc(c.fecha)}"></label>
      </div>` +
      (items.length ? `<div class="ac-lbl">Qué llegó<span class="ac-seg"><button type="button" data-ctodo="todo">Llegó todo</button><button type="button" data-ctodo="nada">Nada</button></span></div>
      <div class="ac-its">${items.map((it, i) => {
        const completo = c.pend[i] <= 0;
        return `<div class="ac-it">
          <div class="ac-it-d">${esc(it.desc || '—')}</div>
          <div class="ac-it-q">${completo ? '' : stp(-1, i)}
            <input type="text" class="ac-qv" inputmode="decimal" data-i="${i}" value="${enInput(c.cant[i])}" aria-label="Cantidad recibida de ${esc(it.desc || 'este renglón')}">
            ${completo ? '' : stp(1, i)}</div>
          <div class="ac-it-m"><span>Pedido <b>${fmtCant(c.pedido[i])}</b> ${esc(it.unidad || '')}</span>${c.recib[i] > 0 ? `<span>Recibido <b>${fmtCant(c.recib[i])}</b></span>` : ''}<span class="ac-mk"></span></div>
        </div>`;
      }).join('')}</div>` : '') +
      `<label class="ac-fld"><span>Observaciones <i>(opcional)</i></span><input type="text" id="ac-obs" class="ac-in" value="${esc(c.obs)}" autocomplete="off"></label>`;
  }

  function marca(q, pend) {
    if (pend <= 0) return q > 0 ? ['mas', 'De más'] : ['done', 'Ya completo'];
    if (q <= 0) return ['no', 'No llegó'];
    if (q === pend) return ['ok', 'Completa'];
    if (q > pend) return ['mas', fmtCant(q - pend) + ' de más'];
    return ['par', 'Quedan ' + fmtCant(pend - q)];
  }

  // Marcas de cada renglón, «Llegó todo / Nada» y el pie.
  function marcarRemito() {
    const c = carga;
    if (!c) return;
    const inputs = [...document.querySelectorAll('#ac-rem .ac-qv')];
    inputs.forEach(inp => {
      const i = +inp.dataset.i, q = c.cant[i] || 0;
      const [cls, txt] = marca(q, c.pend[i]);
      const mk = inp.closest('.ac-it').querySelector('.ac-mk');
      mk.className = 'ac-mk ac-mk--' + cls;
      mk.textContent = txt;
      inp.classList.toggle('is-cero', q <= 0);
    });
    if (inputs.length) {
      const todo = c.cant.every((q, i) => q === c.pend[i]), nada = c.cant.every(q => !q);
      document.querySelector('#ac-rem [data-ctodo="todo"]').classList.toggle('on', todo);
      document.querySelector('#ac-rem [data-ctodo="nada"]').classList.toggle('on', nada && !todo);
    }
    pintarPie();
  }

  function faltaCarga() {
    const c = carga, o = ocs.get(c.oc), f = [];
    if (!c.tipo) f.push('elegir qué es');
    if (!c.file) f.push('el archivo');
    if (c.tipo === 'remito') {
      if (!c.nro.trim()) f.push('el N° de remito');
      if (!c.fecha) f.push('la fecha');
      if ((o.h.items || []).length && !c.cant.some(q => q > 0)) f.push('lo que llegó');
    }
    return f;
  }

  function pintarPie() {
    const c = carga;
    if (!c) return;
    const o = ocs.get(c.oc), f = faltaCarga();
    let cls = 'ok', txt = 'Listo para guardar';
    if (f.length) { cls = 'falta'; txt = 'Falta ' + (f.length > 1 ? f.slice(0, -1).join(', ') + ' y ' + f[f.length - 1] : f[0]); }
    else if (c.tipo === 'remito' && (o.h.items || []).length) {
      const quedan = c.pedido.filter((p, i) => c.recib[i] + (c.cant[i] || 0) < p).length;
      if (!quedan) txt = 'Con este remito se completa la OC';
      else { cls = 'parcial'; txt = 'Entrega parcial: ' + (quedan === 1 ? 'queda 1 renglón' : `quedan ${quedan} renglones`); }
    }
    $('ac-st').className = 'ac-st ac-st--' + cls;
    $('ac-st').textContent = txt;
    const b = $('ac-ok');
    b.disabled = !!f.length || c.guardando;
    b.innerHTML = c.guardando ? '<span class="spinner"></span> Guardando…' : icSvg('checkSm') + (c.tipo ? CARGA[c.tipo].btn : 'Guardar');
    $('ac-cancel').disabled = $('ac-x').disabled = c.guardando;
  }

  function elegirCarga(cam) {
    const i = $(cam ? 'ac-cam' : 'ac-file');
    i.value = '';
    i.click();
  }
  // La foto de la cámara pasa por el escáner (recorte y filtro), como en Facturas y Remitos.
  async function archivoElegido(file, cam) {
    if (!file || !carga) return;
    if (cam && file.type.startsWith('image/') && typeof openScanner === 'function') {
      try { const s = await openScanner(file); if (!s) return; file = s; }
      catch (_) { toast('Escáner no disponible; va la foto original.', 'warning'); }
    }
    if (carga) ponerArchivo(file);
  }
  function ponerArchivo(file) {
    const c = carga;
    if (c.url) URL.revokeObjectURL(c.url);
    c.file = file;
    c.drive = null;
    c.url = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
    if (!c.tipo) { const t = tipoSugerido(file.name); if (t && !tipoCerrado(ocs.get(c.oc), t)) c.tipo = t; }
    pintarCarga();
  }

  async function confirmarRemito(o, c) {
    const exc = c.cant.filter((q, i) => q > c.pend[i]).length;
    if (exc && !await showConfirm('Más de lo pendiente',
      `${exc === 1 ? 'Un renglón supera' : exc + ' renglones superan'} lo que falta entregar en esta OC.\n\n¿Guardar igual?`,
      { boton: 'Guardar igual', tono: 'warn', icono: 'alert' })) return false;
    // Mismo número y proveedor = casi seguro el mismo remito dos veces, y duplicaría lo recibido.
    const nro = c.nro.trim();
    const dup = todosRemitos().find(r => (r.nro || '').trim().toLowerCase() === nro.toLowerCase() &&
      ((r.proveedor && r.proveedor.nombre) || '') === o.prov);
    if (dup && !await showConfirm('Remito repetido',
      `Ya hay un remito ${nro} de ${o.prov || 'este proveedor'} (OC ${dup.nroOC}).\n\n¿Cargarlo igual?`,
      { boton: 'Cargar igual', tono: 'warn', icono: 'alert' })) return false;
    return true;
  }

  async function guardarAdjunto(o, c) {
    const fac = c.tipo === 'factura';
    const subida = fac ? new File([c.file], nombreArchivoDrive('Factura', c.file.name), { type: c.file.type }) : c.file;
    const r = await attachToDriveOC(subida, metaDrive(o));
    const registro = { tipo: fac ? 'factura' : 'otro', nombre: subida.name, ts: Date.now(), por: nombreUsuario, fileId: r.fileId || null, folderId: r.folderId || null };
    o.h.adjuntos = o.h.adjuntos || {};
    o.h.adjuntos['local_' + registro.ts] = registro;
    await registrarAdjuntoOC(o.nro, registro).catch(e => console.warn('registrarAdjunto:', e));
    const fid = r.folderId || o.folder;
    logActivity({
      tipo: fac ? 'factura' : 'adjunto', nroOC: o.nro,
      usuario: { codigo, nombre: nombreUsuario },
      titulo: `${fac ? 'Factura' : 'Adjunto'} en OC ${o.nro} — ${o.prov || 'Sin proveedor'}`,
      detalle: `${subida.name} · ${o.obra || 'Sin obra'}`,
      driveUrl: fid ? `https://drive.google.com/drive/folders/${fid}` : ''
    }).catch(() => {});
    return fac ? `Factura cargada en la OC ${o.nro}.` : `Archivo guardado en la OC ${o.nro}.`;
  }

  async function guardarPresupuesto(o, c) {
    const f = new File([c.file], nombreArchivoDrive('Presupuesto', c.file.name), { type: c.file.type });
    const r = await attachToDriveOC(f, metaDrive(o));
    if (!r.fileId) throw new Error('Drive no devolvió el archivo.');
    o.h.fuenteUrl = `https://drive.google.com/file/d/${r.fileId}/view`;
    await patchHistorialEntry(o.key, { fuenteUrl: o.h.fuenteUrl });
    return `Presupuesto guardado en la OC ${o.nro}.`;
  }

  async function guardarRemitoCarga(o, c) {
    const nro = c.nro.trim();
    // La foto primero: si Drive falla no queda un remito sin comprobante, y si
    // lo que falla es guardarlo, el reintento no la sube dos veces.
    if (!c.drive) {
      const up = new File([c.file], nombreArchivoDrive('Remito', c.file.name, nro), { type: c.file.type });
      const r = await attachToDriveOC(up, metaDrive(o));
      c.drive = { folderId: r.folderId || null, fileId: r.fileId || null,
        url: r.folderId ? `https://drive.google.com/drive/folders/${r.folderId}` : '', archivo: up.name };
    }
    const items = (o.h.items || []).map((it, i) => ({ idx: i, desc: it.desc || '', unidad: it.unidad || '', cantidad: c.cant[i] || 0 }))
      .filter(it => it.cantidad > 0);
    const completa = c.pedido.every((p, i) => c.recib[i] + (c.cant[i] || 0) >= p);
    const record = {
      tipo: 'remito', nro, fecha: c.fecha, timestamp: Date.now(),
      ocKey: o.key, nroOC: o.nro, obra: o.obra || '',
      proveedor: { nombre: o.prov || '', cuit: (o.h.proveedor && o.h.proveedor.cuit) || '' },
      recibidoPor: { codigo, nombre: nombreUsuario },
      items, entrega: completa ? 'total' : 'parcial',
      observaciones: c.obs.trim(), drive: c.drive
    };
    const key = await saveRemito(record);
    (remitosOC[o.nro] = remitosOC[o.nro] || []).push({ ...record, key });

    // Lo mismo que hace Remitos después de guardar, todo best-effort: el
    // resumen de entrega en la OC, el feed y las planillas de Drive.
    const e = calcEntrega(o.h, remitosOC[o.nro]);
    o.h.entrega = { estado: e.estado, remitos: e.remitos.map(r => r.key).filter(Boolean), ultimaFecha: (e.remitos[0] && e.remitos[0].fecha) || null };
    patchHistorialEntry(o.key, { entrega: o.h.entrega }).catch(() => {});
    const n = items.length;
    logActivity({
      tipo: 'remito', nroOC: o.nro, usuario: record.recibidoPor,
      titulo: `Remito ${nro} — ${o.prov || 'Sin proveedor'}`,
      detalle: `OC ${o.nro} · ${o.obra || 'Sin obra'} · ${n} ítem${n !== 1 ? 's' : ''} · ${completa ? 'entrega completa' : 'entrega parcial'}`,
      driveUrl: c.drive.url
    }).catch(() => {});
    sincronizarEntregas({ oc: o.h, ocs: [...ocs.values()].filter(x => !SIN_PDF.includes(x.estado)).map(x => x.h), remitos: todosRemitos() })
      .catch(err => console.error('sincronizarEntregas:', err));
    return `Remito ${nro} cargado en la OC ${o.nro}.`;
  }

  const GUARDAR = { factura: guardarAdjunto, otro: guardarAdjunto, presupuesto: guardarPresupuesto, remito: guardarRemitoCarga };

  async function guardarCarga() {
    const c = carga, o = c && ocs.get(c.oc);
    if (!o || c.guardando || faltaCarga().length) return;
    if (c.tipo === 'remito' && !(await confirmarRemito(o, c))) return;
    c.guardando = true;
    pintarPie();
    try {
      const msj = await GUARDAR[c.tipo](o, c);
      c.guardando = false;
      cerrarCarga();
      if (o.folder) _carpetas.delete(o.folder);
      armar(); pintar(true);
      toast(msj, 'success');
    } catch (e) {
      console.error('guardarCarga:', e);
      c.guardando = false;
      pintarPie();
      toast('No se pudo guardar. ' + (e.message || 'Revisá la conexión y probá de nuevo.'), 'error');
    }
  }

  const traeArchivos = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

  // ---- Visor ----
  // Pantalla completa encima de la página: imagen, PDF (con pdf.js, porque ni
  // Chrome de Android ni iOS muestran bien un PDF en un iframe) o, para el
  // resto, el nombre y un botón para bajarlo. El botón Atrás del teléfono lo
  // cierra.

  const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  let _pdfjs = null;
  function cargarPdfjs() {
    if (_pdfjs) return _pdfjs;
    _pdfjs = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = PDFJS + 'pdf.min.js';
      s.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
        resolve(window.pdfjsLib);
      };
      s.onerror = () => { _pdfjs = null; reject(new Error('No se pudo cargar el visor de PDF')); };
      document.head.appendChild(s);
    });
    return _pdfjs;
  }

  function descargar(blob, nombre) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u; a.download = nombre || 'archivo';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
  }

  // ── Zoom del visor ──
  // z = 1 es «ajustado»: la imagen o cada página del PDF entera a la vista. Cada item es
  // { el, w, h, max? } con el tamaño natural; acá se le fija el tamaño en pantalla (it.k = escala).
  const Z_MIN = 1, Z_MAX = 6;
  function zoomVisor(est, items, alCambiar) {
    const $c = est.el.querySelector('.vis-c');
    const cs = getComputedStyle($c);
    const padW = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padH = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const bar = document.createElement('div');
    bar.className = 'vis-zm';
    bar.innerHTML = `<button type="button" data-z="-" aria-label="Alejar">−</button>`
      + `<button type="button" data-z="0" title="Ajustar a la pantalla">100%</button>`
      + `<button type="button" data-z="+" aria-label="Acercar">+</button>`;
    est.el.appendChild(bar);
    const [bMenos, bAjustar, bMas] = bar.querySelectorAll('button');
    let z = 1;

    function aplicar() {
      const cw = $c.clientWidth - padW, ch = $c.clientHeight - padH;
      items.forEach(it => {
        it.fit = Math.min(cw / it.w, ch / it.h, it.max || Infinity);
        it.k = it.fit * z;
        it.el.style.width  = Math.round(it.w * it.k) + 'px';
        it.el.style.height = Math.round(it.h * it.k) + 'px';
      });
      bAjustar.textContent = Math.round(z * 100) + '%';
      bMenos.disabled = z <= Z_MIN + 0.001;
      bMas.disabled = z >= Z_MAX - 0.001;
      if (alCambiar) alCambiar.luego();
    }
    // Cambia el zoom dejando quieto el punto (cx, cy) de la pantalla, relativo a $c.
    function fijar(nz, cx = $c.clientWidth / 2, cy = $c.clientHeight / 2, desde) {
      const p = desde || { x: ($c.scrollLeft + cx) / z, y: ($c.scrollTop + cy) / z };
      z = Math.min(Z_MAX, Math.max(Z_MIN, nz));
      aplicar();
      $c.scrollLeft = p.x * z - cx;
      $c.scrollTop  = p.y * z - cy;
    }
    const rel = (x, y) => { const r = $c.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
    const alternar = (x, y) => { const q = rel(x, y); fijar(z > 1.05 ? 1 : 2.5, q.x, q.y); };

    bMenos.onclick = () => fijar(z / 1.5);
    bMas.onclick = () => fijar(z * 1.5);
    bAjustar.onclick = () => fijar(1);

    // Ctrl + rueda (también el pellizco del touchpad) hace zoom; la rueda sola scrollea.
    $c.addEventListener('wheel', e => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const q = rel(e.clientX, e.clientY);
      fijar(z * Math.exp(-e.deltaY * 0.01), q.x, q.y);
    }, { passive: false });

    // Pellizco con dos dedos y doble toque.
    let pinza = null, toque = null, ultimoToque = 0;
    const medio = t => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;
    $c.addEventListener('touchstart', e => {
      if (e.touches.length === 2) {
        const m = rel(medio(e.touches).x, medio(e.touches).y);
        pinza = { d: dist(e.touches), z, p: { x: ($c.scrollLeft + m.x) / z, y: ($c.scrollTop + m.y) / z } };
        toque = null;
      } else if (e.touches.length === 1) {
        const t = e.touches[0];
        toque = { x: t.clientX, y: t.clientY, movido: false };
      }
    }, { passive: true });
    $c.addEventListener('touchmove', e => {
      if (pinza && e.touches.length === 2) {
        e.preventDefault();
        const m = medio(e.touches), q = rel(m.x, m.y);
        fijar(pinza.z * dist(e.touches) / pinza.d, q.x, q.y, pinza.p);
      } else if (toque) {
        const t = e.touches[0];
        if (Math.hypot(t.clientX - toque.x, t.clientY - toque.y) > 10) toque.movido = true;
      }
    }, { passive: false });
    $c.addEventListener('touchend', e => {
      if (e.touches.length < 2) pinza = null;
      // Deslizar de costado sin zoom pasa al archivo anterior o al siguiente.
      if (!e.touches.length && toque && toque.movido && est.ir && z <= 1.05 && e.changedTouches.length) {
        const t = e.changedTouches[0], dx = t.clientX - toque.x, dy = t.clientY - toque.y;
        if (Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy)) { toque = null; est.ir(dx < 0 ? 1 : -1); return; }
      }
      if (e.touches.length || !toque || toque.movido) { if (!e.touches.length) toque = null; return; }
      const ahora = Date.now();
      if (ahora - ultimoToque < 300) { e.preventDefault(); alternar(toque.x, toque.y); ultimoToque = 0; }
      else ultimoToque = ahora;
      est.ultimoTouch = ahora;
      toque = null;
    }, { passive: false });
    $c.addEventListener('dblclick', e => {
      if (Date.now() - (est.ultimoTouch || 0) < 800) return;   // ya lo manejó el doble toque
      alternar(e.clientX, e.clientY);
    });

    const alRedimensionar = () => fijar(z);
    window.addEventListener('resize', alRedimensionar);
    est.off.push(() => window.removeEventListener('resize', alRedimensionar));
    est.zoom = { mas: () => fijar(z * 1.5), menos: () => fijar(z / 1.5), ajustar: () => fijar(1), z: () => z };
    aplicar();
  }

  // Dibuja las páginas del PDF: las que están cerca de la vista a la resolución del zoom, el
  // resto a la de «ajustado» (para no llenar la memoria con 20 páginas a 6×).
  function pintorPdf(est, pags) {
    const $c = est.el.querySelector('.vis-c');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Tope de píxeles por canvas: iOS no dibuja canvas de más de ~16 M px.
    const escala = (it, k) => Math.min(k * dpr, Math.sqrt(12e6 / (it.w * it.h)));
    async function pintar(it, s) {
      it.s = s;
      if (it.tarea) it.tarea.cancel();
      const vp = it.pag.getViewport({ scale: s });
      const cv = document.createElement('canvas');
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      const t = it.tarea = it.pag.render({ canvasContext: cv.getContext('2d'), viewport: vp });
      try { await t.promise; } catch (_) { return; }   // cancelada por un zoom más nuevo
      if (it.tarea !== t || _abierto !== est) return;
      it.tarea = null;
      const viejo = it.el.firstChild;
      it.el.replaceChildren(cv);
      if (viejo) viejo.width = viejo.height = 0;      // libera la memoria del canvas anterior
    }
    let corriendo = false, otraVez = false;
    async function afinar() {
      if (corriendo) { otraVez = true; return; }
      corriendo = true;
      try {
        do {
          otraVez = false;
          const r = $c.getBoundingClientRect();
          const cerca = it => {
            const b = it.el.getBoundingClientRect();
            return b.bottom > r.top - r.height && b.top < r.bottom + r.height;
          };
          // Primero las que se ven, después el resto.
          const orden = [...pags.filter(cerca), ...pags.filter(it => !cerca(it))];
          for (const it of orden) {
            if (_abierto !== est || otraVez) break;
            const quiero = escala(it, cerca(it) ? it.k : it.fit);
            if (!it.s || Math.abs(quiero - it.s) / it.s > 0.15) await pintar(it, quiero);
          }
        } while (otraVez && _abierto === est);
      } finally { corriendo = false; }
    }
    let timer = 0;
    afinar.luego = () => { clearTimeout(timer); timer = setTimeout(afinar, 180); };
    est.off.push(() => { clearTimeout(timer); pags.forEach(it => it.tarea && it.tarea.cancel()); });
    return afinar;
  }

  // ── Imprimir ──
  // Se imprimen imágenes (imprimirImagenes, en ui.js): el PDF se vuelve a dibujar
  // página por página a ~180 dpi, aparte de lo que se ve en pantalla.
  async function paginasParaImprimir(est, pags) {
    const out = [];
    for (const it of pags) {
      if (_abierto !== est) return null;
      const s = Math.min(2.5, Math.sqrt(12e6 / (it.w * it.h)));
      const vp = it.pag.getViewport({ scale: s });
      const cv = document.createElement('canvas');
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await it.pag.render({ canvasContext: ctx, viewport: vp }).promise;
      out.push(await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.92)));
      cv.width = cv.height = 0;
    }
    return out;
  }

  function botonImprimir(est, fuentes, opts) {
    const b = est.el.querySelector('[data-a="print"]');
    b.classList.remove('hidden');
    b.onclick = async () => {
      if (b.disabled) return;
      b.disabled = true;
      try {
        const f = await fuentes();
        if (f && _abierto === est) await imprimirImagenes(f, opts);
      } catch (e) {
        console.error('imprimir:', e);
        toast('No se pudo preparar la impresión.', 'error');
      } finally { b.disabled = false; }
    };
  }

  const _bajados = new Map();   // fileId → { blob, nombre, mime } mientras la página esté abierta
  let _abierto = null;

  // La pastilla grande del visor: qué es el archivo.
  const TIPO_VISOR = { oc: 'Orden de Compra', presupuesto: 'Presupuesto', factura: 'Factura', remito: 'Remito', planilla: 'Planilla', otro: 'Otro archivo',
    cotizado: 'Presupuesto cotizado', informe: 'Comparativa' };
  // Los archivos de la OC que se recorren con las flechas, en el orden de nivel3
  // (al final, los presupuestos de la comparativa).
  function navegables(o) {
    const ver = a => !a.noEsta && !a.sinArchivo;
    return [...DOCS.flatMap(([t]) => o.docs.filter(a => a.tipo === t && ver(a))),
      ...o.docs.filter(a => ver(a) && !DOCS.some(([t]) => t === a.tipo)), ...(o.cotDocs || [])];
  }

  async function abrirArchivo(d) {
    if (!d || d.sinArchivo) return;
    // Pasar de un archivo a otro con las flechas reusa la entrada del historial:
    // el botón Atrás cierra el visor de una, no archivo por archivo.
    const heredaHistoria = !!(_abierto && _abierto.conHistoria);
    if (heredaHistoria) _abierto.conHistoria = false;
    cerrarVisor(true);
    const o = d.ocId && ocs.get(d.ocId);
    const lista = o && !d.generar ? navegables(o) : [];
    const pos = lista.findIndex(a => a.id === d.id);
    const cuenta = pos >= 0 && lista.length > 1 ? (pos + 1) + ' de ' + lista.length : '';
    const tipo = TIPO_VISOR[d.tipo];
    const el = document.createElement('div');
    el.className = 'vis';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML = `
      <div class="vis-hd">
        ${tipo ? `<span class="vis-tipo vis-tipo--${esc(d.tipo)}">${esc(tipo)}</span>` : ''}
        <div class="vis-t"><b>${esc(d.nombre)}</b><span>${esc(cuenta)}</span></div>
        ${borrable(d) ? `<button type="button" class="vis-b" data-a="del" title="Borrar" aria-label="Borrar">${icSvg('trash')}</button>` : ''}
        <button type="button" class="vis-b hidden" data-a="print" title="Imprimir" aria-label="Imprimir">${icSvg('print')}</button>
        <button type="button" class="vis-b hidden" data-a="share" title="Compartir" aria-label="Compartir">${icSvg('share')}</button>
        <button type="button" class="vis-b hidden" data-a="down" title="Descargar" aria-label="Descargar"><svg class="icon" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button>
        <a class="vis-b hidden" data-a="drive" target="_blank" rel="noopener" title="Abrir en Drive" aria-label="Abrir en Drive">${icSvg('drive')}</a>
        <button type="button" class="vis-b" data-a="x" title="Cerrar" aria-label="Cerrar">${icSvg('x')}</button>
      </div>
      <div class="vis-c"><div class="vis-msg"><span>Abriendo…</span><div class="vis-bar"><i></i></div></div></div>
      ${cuenta ? `
      <button type="button" class="vis-nav vis-nav--prev" data-a="prev" title="Archivo anterior" aria-label="Archivo anterior" ${pos ? '' : 'disabled'}>${icSvg('chevL')}</button>
      <button type="button" class="vis-nav vis-nav--next" data-a="next" title="Archivo siguiente" aria-label="Archivo siguiente" ${pos < lista.length - 1 ? '' : 'disabled'}>${icSvg('chevR')}</button>` : ''}`;
    document.body.appendChild(el);
    document.body.style.overflow = 'hidden';
    const est = { el, urls: [], off: [] };
    _abierto = est;
    if (heredaHistoria) est.conHistoria = true;
    else { try { history.pushState({ visor: 1, archivo: 1 }, ''); est.conHistoria = true; } catch (_) {} }
    // Las flechas (también ← → y deslizar de costado) pasan al anterior o al siguiente.
    if (cuenta) {
      est.ir = paso => { const otro = lista[pos + paso]; if (otro) abrirArchivo(otro); };
      el.querySelector('[data-a="prev"]').onclick = () => est.ir(-1);
      el.querySelector('[data-a="next"]').onclick = () => est.ir(1);
    }

    const $t = el.querySelector('.vis-t'), $c = el.querySelector('.vis-c');
    el.querySelector('[data-a="x"]').onclick = () => cerrarVisor();
    const bDel = el.querySelector('[data-a="del"]');
    if (bDel) bDel.onclick = () => { cerrarVisor(); borrar(d); };
    const bDrive = el.querySelector('[data-a="drive"]');
    try {
      let x;
      // `generar`: un PDF armado al momento (el control de entregas), no está en Drive.
      if (d.generar) x = await d.generar();
      else {
        // Los archivos viejos sólo tienen carpeta y nombre: se lo busca.
        if (!d.fileId && d.folderId && d.nombre) d.fileId = await findFileInFolder(d.folderId, d.nombre);
        if (!d.fileId) throw new Error('no existe');
        bDrive.href = `https://drive.google.com/file/d/${d.fileId}/view`;
        bDrive.classList.remove('hidden');

        x = _bajados.get(d.fileId);
        if (!x) { x = await bajarDriveArchivo(d.fileId); if (!x.nativo) _bajados.set(d.fileId, x); }
      }
      if (_abierto !== est) return;
      $t.querySelector('b').textContent = x.nombre;
      if (x.nativo) {
        $c.innerHTML = `<div class="vis-msg"><span>Es un documento de Google: se abre en Drive.</span>
          <a class="vis-dl" href="${esc(bDrive.href)}" target="_blank" rel="noopener">Abrir en Drive</a></div>`;
        return;
      }
      const { blob, nombre, mime } = x;
      $t.querySelector('span').textContent = [cuenta, fmtPeso(blob.size)].filter(Boolean).join(' · ');
      const bDown = el.querySelector('[data-a="down"]');
      bDown.classList.remove('hidden');
      bDown.onclick = () => descargar(blob, nombre);
      const file = new File([blob], nombre, { type: mime });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        const bSh = el.querySelector('[data-a="share"]');
        bSh.classList.remove('hidden');
        bSh.onclick = () => navigator.share({ files: [file], title: nombre }).catch(() => {});
      }

      if (/^image\//.test(mime)) {
        const u = URL.createObjectURL(blob); est.urls.push(u);
        const img = new Image();
        img.alt = nombre; img.draggable = false; img.src = u;
        try { await img.decode(); } catch (_) {}
        if (_abierto !== est) return;
        $c.replaceChildren(img);
        // max: una imagen chica no se agranda más que su tamaño real al ajustar.
        zoomVisor(est, [{ el: img, w: img.naturalWidth || 1, h: img.naturalHeight || 1, max: 1 }]);
        botonImprimir(est, async () => [blob], { margen: '10mm', titulo: nombre });
      } else if (mime === 'application/pdf') {
        const pdfjs = await cargarPdfjs();
        const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
        if (_abierto !== est) return;
        const pags = [];
        for (let n = 1; n <= doc.numPages; n++) {
          const pag = await doc.getPage(n);
          if (_abierto !== est) return;
          const vp0 = pag.getViewport({ scale: 1 });
          const div = document.createElement('div');
          div.className = 'vis-p';
          pags.push({ el: div, w: vp0.width, h: vp0.height, pag });
        }
        $c.replaceChildren(...pags.map(p => p.el));
        const afinar = pintorPdf(est, pags);
        zoomVisor(est, pags, afinar);
        $c.addEventListener('scroll', afinar.luego, { passive: true });
        afinar();
        // Sin margen: el PDF ya trae los suyos.
        botonImprimir(est, () => paginasParaImprimir(est, pags), { titulo: nombre });
      } else {
        $c.innerHTML = `<div class="vis-msg"><span>Este tipo de archivo no se puede ver acá.</span>
          <button type="button" class="vis-dl">Descargar</button></div>`;
        $c.querySelector('.vis-dl').onclick = () => descargar(blob, nombre);
      }
    } catch (e) {
      if (_abierto !== est) return;
      console.error('abrirArchivo:', e);
      const msg = /no existe/.test(e.message) ? 'El archivo ya no está en Drive.'
                : !navigator.onLine ? 'Sin conexión: el archivo se abre cuando vuelva la señal.'
                : 'No se pudo abrir el archivo.';
      $c.innerHTML = `<div class="vis-msg"><span>${esc(msg)}</span></div>`;
    }
  }

  function cerrarVisor(sinHistoria) {
    const e = _abierto;
    if (!e) return;
    _abierto = null;
    e.off.forEach(f => f());
    e.urls.forEach(u => URL.revokeObjectURL(u));
    e.el.remove();
    document.body.style.overflow = '';
    if (e.conHistoria && !sinHistoria) { try { history.back(); } catch (_) {} }
  }
  document.addEventListener('keydown', e => {
    if (!_abierto) return;
    if (e.key === 'Escape') return cerrarVisor();
    // Ctrl+P imprime el archivo, no la página de atrás.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      const b = _abierto.el.querySelector('[data-a="print"]');
      if (!b.classList.contains('hidden')) b.click();
      return;
    }
    if (_abierto.ir && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      // Con zoom, las flechas mueven la imagen, como siempre.
      if (!_abierto.zoom || _abierto.zoom.z() <= 1.05) { e.preventDefault(); _abierto.ir(e.key === 'ArrowLeft' ? -1 : 1); }
      return;
    }
    const zm = _abierto.zoom;
    if (!zm || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') zm.mas();
    else if (e.key === '-') zm.menos();
    else if (e.key === '0') zm.ajustar();
  });

  // ---- Arranque ----

  const barra = barraLetras($('ar-abc'), { caja: $('ar-c1'), ancho, elegido: '.ar-fd[aria-current="true"]' });

  async function iniciar() {
    $('ar-ic-search').innerHTML = icSvg('search');
    $('btn-back').addEventListener('click', () => {
      // En la compu los tres niveles están a la vista: no hay nada que cerrar.
      if (ancho.matches) vimecoVolver('menu.html');
      else if (st.oc) ir({ oc: '' });
      else if (st.f) ir({ f: '', oc: '' });
      else vimecoVolver('menu.html');
    });

    if (!(await puedeVer())) {
      estado(`${icSvg('lock')}<span>Archivo es para quien tiene el permiso. Pedíselo a quien administra el sistema.</span>`);
      return;
    }
    try {
      const [hist, rems] = await Promise.all([
        fetch(FIREBASE_CONFIG.databaseURL + '/historial.json').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
        getRemitos()
      ]);
      historial = hist || {};
      remitosOC = {};
      rems.forEach(r => { (remitosOC[r.nroOC] = remitosOC[r.nroOC] || []).push(r); });
    } catch (e) {
      console.error('Archivo:', e);
      estado(`${icSvg('alert')}<span>No se pudo cargar el archivo. Revisá la conexión y volvé a entrar.</span>`);
      return;
    }
    armar();
    if (!ocs.size) {
      estado(`${icSvg('folder')}<span>Todavía no hay OC. Los archivos se guardan solos al emitir una OC y al cargar facturas o remitos.</span>`);
      return;
    }
    leerUrl();
    $('ar-estado').classList.add('hidden');
    $('ar-cuerpo').classList.remove('hidden');

    pintar();
    anotarFuentesViejas().catch(e => console.warn('anotarFuentesViejas:', e));

    $('ar-q').addEventListener('input', () => { limite = PAGINA; pintar(); });
    $('ar-dim').addEventListener('click', e => {
      const b = e.target.closest('[data-dim]'); if (!b || b.dataset.dim === st.v) return;
      // La OC abierta sigue abierta, ahora dentro de su carpeta de esta vista.
      const o = ocs.get(st.oc);
      ir({ v: b.dataset.dim, f: o ? claveOC(o, b.dataset.dim) : '', oc: o ? st.oc : '' });
    });
    $('ar-cuerpo').addEventListener('change', e => { if (e.target.id === 'ar-ord') { st.orden = e.target.value; pintar(true); } });
    $('ar-cuerpo').addEventListener('click', e => {
      const t = e.target.closest('button, a'); if (!t || t.closest('#ar-abc')) return;
      const d = t.dataset;
      if (d.id) abrirArchivo(docsReg.get(d.id));
      else if (d.f) ir({ f: d.f, oc: '' });
      // En la compu la carpeta de la columna 1 puede estar abierta sin estar en la URL.
      else if (d.oc) ir({ f: st.f || vista.f, oc: d.oc, orden: st.orden });
      else if (d.irOc) { const o = ocs.get(d.irOc); $('ar-q').value = ''; ir({ f: claveOC(o, st.v), oc: o.id }); }
      else if (d.irF) { $('ar-q').value = ''; ir({ v: d.irV, f: d.irF, oc: '' }); }
      else if (t.id === 'ar-inc') { st.inc = !st.inc; limite = PAGINA; pintar(true); }
      else if (d.ficha) abrirFicha();
      else if (d.subir) abrirCarga(d.subir === 'elegir' ? '' : d.subir);
      else if (d.ent) verEntrega(d.ent, d.de);
      else if ('cotPdf' in d) verCotizacion();
      else if (d.asignar) asignar(d.asignar);
      else if (t.id === 'ar-mas') { limite += PAGINA; pintar(true); }
    });
    if (document.fonts) document.fonts.ready.then(() => barra.armar());

    // Hoja de carga: botones, campos del remito y archivos (elegidos o soltados).
    $('ar-carga').addEventListener('click', e => {
      const t = e.target.closest('button');
      if (!t || !carga) return;
      const d = t.dataset;
      if (d.ctipo) { carga.tipo = d.ctipo; pintarCarga(); }
      else if (d.cfile) elegirCarga(false);
      else if (d.ccam) elegirCarga(true);
      else if (d.ctodo) {
        carga.cant = d.ctodo === 'todo' ? carga.pend.slice() : carga.cant.map(() => 0);
        document.querySelectorAll('#ac-rem .ac-qv').forEach(inp => { inp.value = enInput(carga.cant[+inp.dataset.i]); });
        marcarRemito();
      }
      else if (d.cstep) {
        const i = +d.i;
        carga.cant[i] = Math.max(0, (carga.cant[i] || 0) + Number(d.cstep));
        document.querySelector('#ac-rem .ac-qv[data-i="' + i + '"]').value = enInput(carga.cant[i]);
        marcarRemito();
      }
      else if (t.id === 'ac-x' || t.id === 'ac-cancel') cerrarCarga();
      else if (t.id === 'ac-ok') guardarCarga();
    });
    $('ar-carga').addEventListener('input', e => {
      const t = e.target;
      if (!carga) return;
      if (t.id === 'ac-nro') carga.nro = t.value;
      else if (t.id === 'ac-fecha') carga.fecha = t.value;
      else if (t.id === 'ac-obs') carga.obs = t.value;
      else if (t.classList.contains('ac-qv')) carga.cant[+t.dataset.i] = Math.max(0, parseArgFloat(t.value) || 0);
      else return;
      marcarRemito();
    });
    $('ac-file').addEventListener('change', e => archivoElegido(e.target.files && e.target.files[0], false));
    $('ac-cam').addEventListener('change', e => archivoElegido(e.target.files && e.target.files[0], true));
    $('ar-carga').addEventListener('dragover', e => {
      if (!carga || carga.guardando || !traeArchivos(e)) return;
      e.preventDefault();
      $('ar-carga').classList.add('drag-over');
    });
    $('ar-carga').addEventListener('dragleave', e => { if (!$('ar-carga').contains(e.relatedTarget)) $('ar-carga').classList.remove('drag-over'); });
    $('ar-carga').addEventListener('drop', e => {
      $('ar-carga').classList.remove('drag-over');
      if (!carga || carga.guardando || !traeArchivos(e)) return;
      e.preventDefault();
      const f = e.dataTransfer.files[0];
      if (f) ponerArchivo(f);
    });
    // En la compu, un archivo soltado sobre la OC abierta abre la hoja con él.
    const c3 = $('ar-c3');
    $('ar-cols').addEventListener('dragover', e => {
      if (!ocs.has(vista.oc) || carga || !traeArchivos(e)) return;
      e.preventDefault();
      c3.classList.add('ar-soltar');
    });
    $('ar-cols').addEventListener('dragleave', e => { if (!$('ar-cols').contains(e.relatedTarget)) c3.classList.remove('ar-soltar'); });
    $('ar-cols').addEventListener('drop', e => {
      c3.classList.remove('ar-soltar');
      if (!ocs.has(vista.oc) || carga || !traeArchivos(e)) return;
      e.preventDefault();
      const f = e.dataTransfer.files[0];
      if (f) abrirCarga(tipoSugerido(f.name), f);
    });
    $('modal-preview-close').addEventListener('click', cerrarFicha);
    $('modal-preview').addEventListener('click', e => { if (e.target.id === 'modal-preview') cerrarFicha(); });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || _abierto) return;
      // Con una confirmación abierta encima, el Escape es de ella.
      const conf = $('modal-confirm');
      if (carga) { if (!conf || conf.classList.contains('hidden')) cerrarCarga(); }
      else if (fichaAbierta()) cerrarFicha();
    });
    window.addEventListener('popstate', () => {
      if (_popPropio) { _popPropio = false; return; }
      if (carga) { carga.conHistoria = false; cerrarCarga(); return; }
      if (_abierto) { _abierto.conHistoria = false; cerrarVisor(); return; }
      leerUrl(); pintar();
    });
    ancho.addEventListener('change', () => pintar());
  }

  iniciar();
})();
