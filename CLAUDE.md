# VIMECO OC — Instrucciones para Claude Code

## Versión en commits

El hook `.githooks/prepare-commit-msg` **inyecta automáticamente** el número de versión deployada en cada commit. No es necesario calcularlo manualmente.

El hook lee la versión actual de `menu.html` (`menu-version`), suma 1, y la inserta en el mensaje:

```
feat: descripción  →  feat: v081 descripción
```

### Si el hook no funciona (nueva clon / reinstalación)
```
git config core.hooksPath .githooks
```

### Regla de proceso para commits
1. **Siempre hacer `git pull --rebase` antes de `git commit`** para asegurar que la versión leída en `menu.html` es la última bumpeada por CI.
2. El hook se encarga del número; solo escribir la descripción en el mensaje.

---

## Stack y estructura

PWA estática (HTML/CSS/JS). Deploy en GitHub Pages vía GitHub Actions (`deploy.yml`).

- `build.js` — incrementa la versión en `menu.html` (la fuente) y copia el número a `caja.html`, `perfil.html` e `index.html`; inyecta secrets
- `deploy.yml` — hace `git add app.html caja.html menu.html index.html sw.js` después del build y commitea el bump
  (`perfil.html` no está en la lista: el sitio publicado lleva su número, pero en el repo queda uno atrás)
- Versión sincronizada: todas esas páginas tienen siempre el mismo número. `app.html` no muestra versión

## Empresas que emiten OC

VIMECO y otras (un consorcio de cooperación): `empresas.html` + `js/empresasConfig.js` (Administración, sólo 0000) y
`js/empresas.js` (lectura con caché en localStorage, número, contador). Todo bajo **un** nodo `/empresas` (necesita su regla
en la consola de Firebase): `datos/{id}` (razón social, CUIT, IIBB, domicilio, `prefijo`, `inactiva`), `logos/{id}`
(`{dataURL,w,h}`) y `contador/{id}`. VIMECO (`vimeco`) existe siempre con `EMPRESA_VIMECO` (antes fijo en ocGenerator);
lo guardado en `datos/vimeco` lo pisa campo por campo.
- Numeración: VIMECO sigue con `{código}-{8 dígitos}` y `/oc_counter`; las otras, `{prefijo}{2 últimos dígitos del código}-{6}`
  (VC01-000001) con su contador.
- Quién emite para cuál: `/usuarios/{c}/empresas` `{vimeco:true, vc:true}` (sin el campo, sólo VIMECO; 0000, todas), en la ficha de Usuarios.
  Con más de una, la OC pregunta antes de cargar (y en «Generar otra orden»); la pastilla «Emite …» del hero la cambia.
  El borrador y «Usar como base» conservan la empresa.
- La OC guarda la copia impresa en `_payload.empresa` (el PDF se regenera igual aunque cambien los datos) y, si no es
  VIMECO, `empresa {id,nombre}` en `/historial` (marca en Historial y en la ficha). Obras, carpetas de Drive, firmantes y Reportes son comunes.

## Drive — estructura de carpetas

`COMPRAS`, `CAJAS`, `PERSONAL` y `EQUIPOS` son carpetas hermanas (mismo nivel).

```
COMPRAS/
  OBRAS/{Obra}/{YYYY-MM-DD | Proveedor}/
  PROVEEDORES/{Proveedor}/{YYYY-MM-DD | Proveedor}/
CAJAS/{Usuario}/{YYYY-MM}/Fotos|Archivos|planilla.xlsx
PERSONAL/...
EQUIPOS/{Código - Descripción}/archivos   ← documentación de cada equipo (ficha)
```

IDs de OBRAS/PROVEEDORES/CAJAS/EQUIPOS se cachean en Firebase `/drive_config/`.
Los documentos de cada equipo se indexan en `/equipos_docs/{key}` (`folderId` + `archivos`).

**Archivo** (`archivo.html` + `js/archivo.js`, permiso `archivo`, siempre para `0000`) muestra los
archivos de Compras por mes, obra o proveedor → OC → archivos, con la estética de la pantalla Archivo
de Leva. No tiene índice propio: se arma con `/historial` (carpetas, `fuenteUrl`, `adjuntos`) y
`/remitos` (`drive`), y lista en Drive sólo la carpeta de OBRAS de las OC que se ven (para encontrar
el PDF `OC_{nro}_…` y el presupuesto). Esa carpeta la comparten las OC del mismo proveedor y día: lo
que no se puede atribuir va en «En la misma carpeta de Drive». El visor baja con `bajarDriveArchivo`.
En la OC abierta, «Cargar archivo» (o soltar un archivo encima, o los huecos «Falta …») abre una hoja para
cargar ahí mismo factura, remito (N°, fecha y cantidades), presupuesto u otro: guarda igual que Facturas,
Remitos y la autorización (`adjuntos`, `/remitos` + `entrega` + planillas, `fuenteUrl`), sin la cola offline.
Pantalla (v354 de Leva): renglones simples y la OC como lista de control (tilde lo que está, «Cargar» lo que falta);
«Incompletas» filtra carpetas, OC y búsqueda. En la compu siempre hay carpeta y OC abiertas: `vista` es lo que se ve,
`st` lo elegido (lo que va en la URL). Por proveedor usa `js/barraLetras.js`. Desde el visor se borra (tacho, `borrar`):
el archivo va a la papelera de Drive y se limpia `adjuntos/{k}`, `fuenteUrl` o `drive` del remito (el remito y sus
cantidades quedan); no el PDF de la OC ni lo cotizado, y si otro registro nombra el mismo archivo sólo se lo suelta.
Si la OC salió de Cotizaciones (`cotizacionId`), abajo va «Cotización»: el informe de la comparativa en PDF
(`js/cotizacionPDF.js`, armado al momento con `cuadroDeCotizacion` de `cotizacionCalc.js`) y los presupuestos comparados (el elegido marcado).
Hasta v326 la OC emitida subía el presupuesto a Drive sin guardar `fuenteUrl` (sólo lo guardaba el pedido de
autorización): Archivo se lo anota al listar la carpeta (`anotarFuentes`) y una pasada única recorrió todas
(marca `/drive_config/fuentesAnotadas`; si se borra, se repite).

`CAJAS` y `PERSONAL` originalmente vivían dentro de COMPRAS. Una migración única
best-effort (`_ensureOutsideCompras` en `js/drive.js`, guardada por los flags
`/drive_config/cajasMovedOut` y `personalMovedOut`) las mueve al padre de COMPRAS.

**Borrador de archivos** (`js/borradorArchivo.js`, traído de Leva): el archivo elegido en Facturas y el remito
a medio cargar (foto + N°, fecha, observaciones, cantidades) quedan en IndexedDB del dispositivo, por usuario,
hasta subirlos o descartarlos a propósito (vence a los 7 días): salir sin querer de la pantalla no los pierde.

## Caja Chica — lógica por mes

- El monto de Ingreso y Egreso acepta cuentas (`=1500+230,50`, `3x1200`) y el punto como coma (`1500.50`):
  `js/montoCalc.js` (`tests/montoCalc.test.js`, sin eval). Con el campo enfocado aparecen + − × ÷ (el teclado numérico
  del teléfono no los trae) y el resultado; al salir, la cuenta se reemplaza por el resultado.

- Todo filtrado por mes (sin opción "Todos los movimientos")
- **Saldo = Excedente anterior + Ingresos del mes − Egresos del mes** (con arrastre acumulado).
  El "Excedente anterior" es el neto de todos los movimientos de meses previos al seleccionado.
- El Excel sincronizado a Drive refleja el mismo cálculo (fila "Excedente anterior" + saldo acumulado)
- Excel se sincroniza automáticamente a Drive tras cada movimiento
- Ingresos y Egresos guardan **fecha puntual** (el mes del arrastre sale de esa fecha).
  Hasta v145 el Ingreso elegía mes y se guardaba como día 1: los ingresos previos tienen fecha `-01`.
- Cada **Egreso** se imputa a una **obra** (obligatoria, lista de `/obras` activas). Los egresos
  previos a v146 no tienen obra: se muestran como "—" y suman en "Sin obra" en el Excel.

## Reportes (una sola página, traído de Leva v355)

`reportes.html`, sin pestañas: elegir obra y período (6 meses / Todo), tarjeta con el total y la curva por mes (tocar un
mes lo filtra), **Resumen** plegado (30 días y «Para mirar»), **Obras** (se despliegan; presupuesto y plazo ahí mismo) y
**Detalle** (buscador + Proveedores, Precios, Pendientes, Responsables, Equipos, Órdenes de compra). Enlaces:
`?obra=`, `?equipo=`, `?ficha={key}`, `?tab=`. Con una obra elegida, la flecha vuelve primero a toda la empresa.
JS: `reportes.js` (datos, estado `EX`, ficha de OC, PDF), `reportesObras.js`, `reportesResumen.js` (`tests/resumen.test.js`),
`reportesPrecios.js` (`tests/precios.test.js`), `reportesDetalle.js`; el PDF (`resumenPDF.js`) dibuja la misma curva. Usa `voc()` de
`js/vocabulario.js` (de Leva; en VIMECO queda siempre el preset de construcción: obra / equipo / jefe de obra). Sólo OC firmes, desde el corte de Drive
y sin las de prueba (`esOCPrueba` en `driveBackup.js`); totales en pesos al oficial de cada OC.
- **Presupuesto y plazo** de obra (`js/presupuesto.js`, `tests/presupuesto.test.js`): `/obras/{k}/presupuesto`
  `{moneda, total, rubros?}` y `/obras/{k}/plazo` `{inicio, n, unidad}`, opcionales. Se cargan en la ficha de Obras
  y al desplegar la obra en Reportes. Estilos `.pres-*` en `styles.css`.
- Lo operativo que estaba en Reportes (OC duplicadas, «Unificar obras», eliminar OC) pasó a **Novedades**
  (`js/novedadesDatos.js`). Salieron la pestaña Proveedores, la moneda USD/blue y el rango libre.
  Los egresos de Caja no suman al gasto de obra en Reportes (sólo OC).

## Navegación

- **Cabecera «‹ Título»** (traída de Leva): la flecha va a la izquierda del logo; en el teléfono se va el logo y queda
  «‹ Título». `vimecoVolver(padre)` (`js/ui.js`) sube siempre a la pantalla madre, venga de donde venga (nunca a la última abierta);
  dos toques seguidos a la flecha van al menú, salvo con cambios sin guardar (`window.vimecoCambiosSinGuardar`).

- `menu.html` (raíz) → dos secciones: **Compras** (`compras.html`) y **Caja** (`caja.html`)
- `compras.html` → submenú: Órdenes de Compra (`app.html`), Facturas (`facturas.html`), Historial (`historial.html`)
- El logo/header de las páginas de Compras vuelve a `compras.html`; el de Caja vuelve a `menu.html`
- `menu.html` → **Archivo** (`archivo.html`), para `0000` y el permiso `archivo`.
- **Perfil** (`perfil.html` + `js/perfil.js`, traído de Leva): se entra tocando la pastilla del nombre en el
  header de cualquier pantalla (`js/ui.js`). Tiene la firma (`/firmas/{código}`, antes en el menú ☰ de la OC),
  «Tu nombre en las OC» (`/usuarios/{código}/nombreOC`, va debajo de la firma en el PDF; las listas siguen con
  `nombre`; caché en `localStorage` vía `nombreOCGuardado`), qué puede hacer cada uno, notificaciones y
  Cerrar sesión (ya no está en el menú). Al autorizar se guarda `autorizacion.firmanteOC` (el nombre del PDF).
  `app.html` ya no tiene menú ☰ ni versión.
- `compras.html` → **Cotizaciones** (`cotizaciones.html` + `js/cotizaciones.js`; para 0000 y el permiso `cotizaciones`, que se habilita en Usuarios como un módulo más): comparativa por obra
  con 2 a 6 presupuestos. Cada uno se lee al subirlo con `extractFromFile` y va a Drive
  `COMPRAS/COTIZACIONES/{Obra}/{fecha título}/`. «Comparar» hace una llamada a `compararPresupuestos`
  (`CADENA_COMPARA` en `js/gemini.js`: Flash grandes pensando a fondo, lite de última red), que sólo empareja
  renglones por índice y lee condiciones. Las cuentas («mismo producto» / «con parecidos», sin IVA, cantidad
  editable por renglón) salen de `js/cotizacionCalc.js` (`tests/cotizacion.test.js`). Datos en `/cotizaciones/{id}`.
  «Abrir la Orden de Compra» precarga la OC con la lectura (`sessionStorage.oc_desde_cotizacion`) y el archivo
  (IndexedDB `vimeco-borrador-oc`, clave `cotizacion_{código}`). La OC guarda `cotizacionId` y cierra la comparativa.
- `menu.html` → **Proveedores** (`proveedores.html`, para todos): ficha editable de cada proveedor, artículos
  comprados con el último precio y comparación por artículo. Lo tildado abre `app.html` precargado vía
  `sessionStorage.oc_desde_proveedor` (`loadOCDesdeProveedor`). Todos ven precios por unidad; no se muestran
  totales de OC ni cantidades de compras ajenas (salvo admins).

## Remitos

`remitos.html` tiene dos solapas: **Entregas por OC** (cada OC se despliega: remitos, qué trajo cada uno, acumulado y
lo que falta) y **Remitos cargados**. Un remito se corrige (N°, fecha, cantidades, observaciones, foto) con «Corregir»,
en la lista o en su ficha: guarda `editado {ts,codigo,nombre}` y recalcula `entrega` y las planillas.

## Traído de Leva (v328)

- **Confirmación al generar la OC** (`abrirOCLista` en `js/app.js`): reemplaza al formulario con N°, proveedor y monto;
  «Generar otra orden», «Otra al mismo proveedor», compartir/descargar el PDF de nuevo. Queda guardada (localStorage
  `vimeco_oc_lista_{código}` + IndexedDB del borrador) hasta 1 hora; si no se pudo registrar, «Reintentar».
- **Pastilla del archivo** (`js/fichaArchivo.js`, estilos `.pa-*` y `.pa-vis-*`): presupuesto (OC), Factura/Otro
  (Facturas) y Remito; abre una ficha con vista previa, Abrir (visor propio: foto o PDF con pdf.js), Recortar y Quitar.
- **Escáner** de Leva (`js/scanner.js` entero): ~1 s en vez de ~8 s, Original/Mejorar; «Sacar foto» en la OC pasa por el escáner.
- **IVA incluido exacto**: `OCCalc.netosSinIVA` reparte el neto entre renglones (el total coincide con el presupuesto).
- **Cotización del dólar en la OC**: `tcUSD`/`tcOrigen` (del presupuesto si la IA la lee, si no el oficial promedio,
  editable); va al PDF y a `/historial/{k}/cotizacion.usada`.
- **Cuentas en las celdas de ítems** (Cantidad y Precio unit., tabla y tarjetas del teléfono): `=173700/9`, `3x1200`, como en Excel,
  con `calcMonto` de `js/montoCalc.js` (cantidad a 4 decimales, precio a 2). Al salir de la celda queda el resultado; si la cuenta
  está mal queda en rojo (`.celda-cuenta-mal`) y el ítem conserva el último valor válido.
- Encabezados de la OC en un renglón; push: «Activadas» sólo con token registrado; Novedades con acciones en círculos
  en el teléfono; Facturas con el cuadradito verde/durazno según la factura.
