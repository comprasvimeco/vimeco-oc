/* =====================================================
   VIMECO S.A. — PDF del "Resumen del período"
   resumenPDF.js

   Documento A4 apaisado con el resumen de compras de un rango de fechas:
   franja de totales, la curva de lo comprado, obras y proveedores del período
   y el listado de las OC (el mismo que se ve en pantalla, buscador incluido).

   No sabe nada de monedas ni de conversiones: recibe todo ya formateado
   desde reportes.js (ver el contrato en generateResumenBlob).
   ===================================================== */

/* global jspdf, LOGO_BASE64, C, EMPRESA_VIMECO */

// ─── Paleta / datos fijos ────────────────────────────
// Se toman de ocGenerator.js si está cargado (misma identidad que la OC);
// si no, valen estos fallbacks. `typeof` porque son const de script, no
// propiedades de window: un acceso directo tiraría ReferenceError.
const RC = (typeof C !== 'undefined') ? C : {
  azul: [43, 57, 70], azulMed: [61, 81, 102], amarillo: [225, 174, 58],
  gris: [242, 242, 242], borde: [170, 170, 170], blanco: [255, 255, 255], negro: [20, 20, 20]
};
const RV = (typeof EMPRESA_VIMECO !== 'undefined') ? EMPRESA_VIMECO : { cuit: '30-50424533-7' };

// ─── Geometría A4 apaisado ───────────────────────────
const RP = {
  w: 297, h: 210,
  ml: 10, mt: 10, mb: 14,
  get cw()   { return this.w - 2 * this.ml; },   // 277mm
  get maxY() { return this.h - this.mb; }        // 196mm
};

// Anchos de la tabla del listado, en mm (suman 277).
const T_COLS = [18, 28, 70, 58, 40, 33, 30];
const T_HEAD = ['Fecha', 'N° OC', 'Proveedor', 'Obra', 'Responsable', 'Importe', 'Equipo / tipo'];
const T_ALIGN = ['left', 'left', 'left', 'left', 'left', 'right', 'left'];
const ROW_H = 5.6;

// ─── API ─────────────────────────────────────────────

/*  data = {
      rango:      'Nave Industrial · Últimos 6 meses · al 02/11/2026',
      archivo:    'Nave Industrial últimos 6 meses',   // para el nombre del archivo
      notas:      ['...'],                        // pie del documento
      kpis:       [{ lbl, val, sub }],            // hasta 5
      curva:      { titulo, miles, cortes: [{ x, v }] } | null,   // el último corte está en curso
      topObras:   [{ label, val, pct, uso, plazo }],   // uso y plazo: '85%' o ''
      topProv:    [{ label, val, pct }],
      ocs:        [{ fecha, nroOC, proveedor, obra, equipo, responsable, importe }],
      totalStr:   '$ 8.400.000',                  // de todo el período
      totalLista: '$ 2.100.000',                  // de las OC listadas
      generado:   '01/09/2026 14:32'
    }  */
function buildResumenDoc(data) {
  let jsPDFClass = null;
  if (window.jspdf && window.jspdf.jsPDF)  jsPDFClass = window.jspdf.jsPDF;
  else if (window.jsPDF)                   jsPDFClass = window.jsPDF;
  else throw new Error('jsPDF no está disponible');

  const doc = new jsPDFClass({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  let y = drawResHeader(doc, data);
  y = drawKpis(doc, data, y + 4);
  y = drawCurva(doc, data, y);
  y = drawTops(doc, data, y + 5);
  drawTabla(doc, data, y + 8);
  drawPies(doc, data);

  return doc;
}

function generateResumenBlob(data) {
  return buildResumenDoc(data).output('blob');
}

function resumenFileName(data) {
  const r = String(data.archivo || '').replace(/[\\/:*?"<>|]+/g, ' ').trim().replace(/\s+/g, '_');
  return `Resumen_compras_${r || 'periodo'}.pdf`;
}

// ─── Encabezado ──────────────────────────────────────
function drawResHeader(doc, data) {
  const x0 = RP.ml, y = RP.mt, H = 22;

  doc.setFillColor(...RC.azul);
  doc.rect(x0, y, RP.cw, H, 'F');

  // Logo sobre placa blanca (el PNG es de tinta oscura y sobre el azul se pierde).
  const logoSrc = typeof LOGO_BASE64 !== 'undefined' ? LOGO_BASE64 : null;
  if (logoSrc) {
    try {
      const fmt = logoSrc.startsWith('data:image/png') ? 'PNG' : 'JPEG';
      const LOGO_RATIO = 82 / 400;                 // relación real del archivo
      const lw = 46, lh = lw * LOGO_RATIO;
      doc.setFillColor(...RC.blanco);
      doc.rect(x0 + 3, y + 3, lw + 6, H - 6, 'F');
      doc.addImage(logoSrc, fmt, x0 + 6, y + (H - lh) / 2, lw, lh);
    } catch (_) {}
  }

  doc.setTextColor(...RC.blanco);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text('RESUMEN DE COMPRAS', x0 + 62, y + 10);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(String(data.rango || ''), x0 + 62, y + 16.5);

  // Total del período, alineado a la derecha de la franja.
  const xr = x0 + RP.cw - 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(200, 214, 230);
  doc.text('TOTAL DEL PERÍODO', xr, y + 8, { align: 'right' });
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(...RC.blanco);
  doc.text(String(data.totalStr || '—'), xr, y + 16.5, { align: 'right' });

  return y + H;
}

// ─── Franja de totales ───────────────────────────────
function drawKpis(doc, data, y) {
  const kpis = (data.kpis || []).slice(0, 5);
  if (!kpis.length) return y;

  const gap = 3;
  const w   = (RP.cw - gap * (kpis.length - 1)) / kpis.length;
  const H   = 17;

  kpis.forEach((k, i) => {
    const x = RP.ml + i * (w + gap);
    doc.setFillColor(...RC.gris);
    doc.rect(x, y, w, H, 'F');
    // Filete de color a la izquierda: azul salvo que el KPI pida otro.
    doc.setFillColor(...(k.color || RC.azulMed));
    doc.rect(x, y, 1.4, H, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(110, 118, 128);
    doc.text(String(k.lbl || '').toUpperCase(), x + 4, y + 5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(...(k.color || RC.azul));
    doc.text(fit(doc, String(k.val ?? '—'), w - 6), x + 4, y + 11.5);

    if (k.sub) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(110, 118, 128);
      doc.text(fit(doc, String(k.sub), w - 6), x + 4, y + 15.4);
    }
  });

  return y + H;
}

// ─── Curva de lo comprado ────────────────────────────
// La misma de la pantalla (curvaSvg, en reportes.js): no se pasa de los valores y el
// último tramo va punteado, porque ese mes o esa semana todavía no terminó.
function drawCurva(doc, data, y) {
  const c = data.curva, cortes = (c && c.cortes) || [];
  if (cortes.length < 2) return y;
  y += 5;
  const n = cortes.length, H = 34, x0 = RP.ml, base = y + H - 6, alto = H - 17;
  const mx = Math.max(...cortes.map(k => k.v), 1), paso = RP.cw / n;
  const p = cortes.map((k, i) => [x0 + (i + .5) * paso, base - k.v / mx * alto]);

  doc.setDrawColor(...RC.borde);
  doc.setLineWidth(0.3);
  doc.rect(x0, y, RP.cw, H, 'S');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...RC.azul);
  doc.text(String(c.titulo || '').toUpperCase(), x0 + 3, y + 4.6);
  doc.setLineWidth(0.2);
  doc.line(x0 + 3, base, x0 + RP.cw - 3, base);

  const d = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0]));
  const t = p.map((_, i) => i === 0 || i >= n - 2 || d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]));
  // doc.lines() pide cada tramo relativo a su punto de partida.
  const tramo = i => {
    const w = p[i][0] - p[i - 1][0], h = p[i][1] - p[i - 1][1];
    return [w / 3, t[i - 1] * w / 3, w * 2 / 3, h - t[i] * w / 3, w, h];
  };
  const firmes = p.slice(1, n - 1).map((_, i) => tramo(i + 1));
  if (firmes.length) {
    const ult = p[n - 2];
    doc.setFillColor(232, 238, 245);
    doc.lines([[0, p[0][1] - base], ...firmes, [0, base - ult[1]]], p[0][0], base, [1, 1], 'F', true);
  }
  doc.setDrawColor(...RC.azul);
  doc.setLineWidth(0.5);
  if (firmes.length) doc.lines(firmes, p[0][0], p[0][1], [1, 1], 'S', false);
  doc.setLineDashPattern([1.2, 1], 0);
  doc.lines([tramo(n - 1)], p[n - 2][0], p[n - 2][1], [1, 1], 'S', false);
  doc.setLineDashPattern([], 0);

  // Con muchos cortes los rótulos se pisan: uno cada tantos, contando desde el último.
  const cada = Math.ceil(n / 18);
  const dec = c.miles || mx >= 1e9 ? 0 : 1;
  cortes.forEach((k, i) => {
    if ((n - 1 - i) % cada) return;
    doc.setFillColor(...RC.azul);
    doc.circle(p[i][0], p[i][1], 0.7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...RC.azul);
    const v = k.v ? (k.v / (c.miles ? 1e3 : 1e6)).toLocaleString('es-AR', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : '0';
    doc.text(v, p[i][0], p[i][1] - 1.8, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(120, 128, 138);
    doc.text(String(k.x), p[i][0], base + 4, { align: 'center' });
  });
  return y + H;
}

// ─── Top obras / top proveedores ─────────────────────
function drawTops(doc, data, y) {
  const cols = [
    { titulo: 'Obras del período',      rows: data.topObras || [] },
    { titulo: 'Proveedores del período', rows: data.topProv  || [] }
  ].filter(c => c.rows.length);
  if (!cols.length) return y;

  const gap = 5;
  const w   = (RP.cw - gap * (cols.length - 1)) / cols.length;
  const filas = Math.max(...cols.map(c => c.rows.length));
  const H = 6 + filas * 5 + 1.5;

  cols.forEach((col, i) => {
    const x = RP.ml + i * (w + gap);

    doc.setDrawColor(...RC.borde);
    doc.setLineWidth(0.3);
    doc.rect(x, y, w, H, 'S');

    doc.setFillColor(...RC.azul);
    doc.rect(x, y, w, 6, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...RC.blanco);
    doc.text(col.titulo.toUpperCase(), x + 3, y + 4.1);
    // Con presupuesto: cuánto se gastó de él y cuánto pasó del plazo.
    const conUso = col.rows.some(r => r.uso), conPlazo = col.rows.some(r => r.plazo);
    const extra = [conUso && ['Gastado', 'uso'], conPlazo && ['Plazo', 'plazo']].filter(Boolean);
    const corre = extra.length * 15;
    doc.setFontSize(6.5);
    extra.forEach(([h], e) => doc.text(h, x + w - 3 - (extra.length - 1 - e) * 15, y + 4.1, { align: 'right' }));

    col.rows.forEach((r, j) => {
      const ry = y + 6 + j * 5;
      if (j % 2) { doc.setFillColor(248, 249, 251); doc.rect(x + 0.4, ry, w - 0.8, 5, 'F'); }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...RC.negro);
      doc.text(fit(doc, r.label, w - 58 - corre), x + 3, ry + 3.6);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...RC.azul);
      doc.text(String(r.val), x + w - 18 - corre, ry + 3.6, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(120, 128, 138);
      doc.text(String(r.pct), x + w - 3 - corre, ry + 3.6, { align: 'right' });
      doc.setTextColor(...RC.negro);
      extra.forEach(([, k], e) => doc.text(String(r[k] || '—'), x + w - 3 - (extra.length - 1 - e) * 15, ry + 3.6, { align: 'right' }));
    });
  });

  return y + H;
}

// ─── Listado de OC ───────────────────────────────────
function drawTabla(doc, data, y) {
  const xs = buildResXs(RP.ml, T_COLS);
  const ocs = data.ocs || [];

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...RC.azul);
  doc.text(`Órdenes de compra emitidas (${ocs.length})`, RP.ml, y);
  y += 3;

  if (!ocs.length) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(120, 128, 138);
    doc.text('No hay órdenes de compra emitidas en el período.', RP.ml, y + 5);
    return;
  }

  y = drawTablaHead(doc, xs, y);

  ocs.forEach((oc, i) => {
    if (y + ROW_H > RP.maxY) {
      doc.addPage();
      y = drawTablaHead(doc, xs, RP.mt);
    }

    if (i % 2) {
      doc.setFillColor(248, 249, 251);
      doc.rect(RP.ml, y, RP.cw, ROW_H, 'F');
    }

    const vals = [oc.fecha, oc.nroOC, oc.proveedor, oc.obra,
                  oc.responsable, oc.importe, oc.equipo];
    vals.forEach((v, c) => {
      if (c === 5) { doc.setTextColor(...RC.negro); doc.setFont('helvetica', 'bold'); }
      else if (c === 1) { doc.setTextColor(...RC.azulMed); doc.setFont('helvetica', 'bold'); }
      else { doc.setTextColor(...RC.negro); doc.setFont('helvetica', 'normal'); }
      doc.setFontSize(7.5);
      const txt = fit(doc, String(v ?? ''), T_COLS[c] - 3);
      doc.text(txt, resTextX(xs[c], T_COLS[c], T_ALIGN[c]), y + 3.8,
        T_ALIGN[c] === 'right' ? { align: 'right' } : undefined);
    });

    doc.setDrawColor(225, 229, 234);
    doc.setLineWidth(0.2);
    doc.line(RP.ml, y + ROW_H, RP.ml + RP.cw, y + ROW_H);
    y += ROW_H;
  });

  // Cierre: total del listado repetido al pie de la tabla.
  if (y + 7 > RP.maxY) { doc.addPage(); y = RP.mt; }
  doc.setFillColor(...RC.azul);
  doc.rect(RP.ml, y, RP.cw, 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...RC.blanco);
  doc.text(`TOTAL · ${data.ocs.length} OC`, RP.ml + 3, y + 4.7);
  doc.setFontSize(10);
  doc.text(String(data.totalLista || data.totalStr || ''), RP.ml + RP.cw - 3, y + 4.8, { align: 'right' });
}

function drawTablaHead(doc, xs, y) {
  doc.setFillColor(...RC.azulMed);
  doc.rect(RP.ml, y, RP.cw, 6, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(...RC.blanco);
  T_HEAD.forEach((h, c) => {
    doc.text(h.toUpperCase(), resTextX(xs[c], T_COLS[c], T_ALIGN[c]), y + 4,
      T_ALIGN[c] === 'right' ? { align: 'right' } : undefined);
  });
  return y + 6;
}

// ─── Pie de todas las páginas ────────────────────────
// Va al final para poder escribir "página N de M".
function drawPies(doc, data) {
  const total = doc.getNumberOfPages();
  const notas = (data.notas || []).join('  ·  ');
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    const y = RP.h - 8;
    doc.setDrawColor(...RC.borde);
    doc.setLineWidth(0.3);
    doc.line(RP.ml, y - 3, RP.ml + RP.cw, y - 3);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(120, 128, 138);
    doc.text(fit(doc, `VIMECO S.A. · CUIT ${RV.cuit} · generado el ${data.generado}`, 150), RP.ml, y);
    if (notas) doc.text(fit(doc, notas, RP.cw), RP.ml, y + 3.2);
    doc.text(`Página ${p} de ${total}`, RP.ml + RP.cw, y, { align: 'right' });
  }
}

// ─── Utilidades ──────────────────────────────────────

// Recorta el texto al ancho de la columna. splitTextToSize parte por palabras:
// si sobra más de una línea, se muestra la primera con puntos suspensivos.
function fit(doc, txt, w) {
  const s = String(txt ?? '');
  if (!s) return '';
  if (doc.getTextWidth(s) <= w) return s;
  const lines = doc.splitTextToSize(s, w);
  let out = lines[0] || s;
  // Una sola palabra larga puede seguir excediendo: se corta a mano.
  while (out.length > 1 && doc.getTextWidth(out + '…') > w) out = out.slice(0, -1);
  return out + '…';
}

function buildResXs(startX, cols) {
  const xs = [startX];
  cols.slice(1).forEach((_, i) => xs.push(xs[i] + cols[i]));
  return xs;
}

function resTextX(colX, colW, align) {
  if (align === 'right')  return colX + colW - 1.5;
  if (align === 'center') return colX + colW / 2;
  return colX + 1.5;
}

window.generateResumenBlob = generateResumenBlob;
window.resumenFileName     = resumenFileName;
