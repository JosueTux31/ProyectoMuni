// Módulo de enlaces de internet: inicio del módulo, lista, registro, ficha
// (datos, archivos e historial). Cada enlace es un servicio de internet de
// un proveedor: su identificación y la del suscriptor, la red con su
// máscara, gateway y broadcast, el edificio donde está y sus archivos de
// configuración de red, infografías de red y notas. Todo pasa por las APIs
// de /api/internet/enlaces/ (procedimientos almacenados).
import { api, apiSubir, ErrorApi, ruta } from "./api.js";
import {
  abrirFormulario, botonCargando, cargandoHTML, confirmar, debounce, errorHTML, esc, eventoFila, fecha, icono,
  limpiarErrores, mostrarErrores, nombreCompleto, tablaHTML, toast, urlApi, vacioHTML,
} from "./ui.js";
import { filasCatalogo } from "./datos.js";
import { feedAuditoria } from "./auditoria.js";
import { abrirVisor, abrirVistaPrevia } from "./zoom.js";
import { descargarTexto, marcaArchivo, textoCsv } from "./logs_ui.js";
import { coordenadas, enlaceMaps } from "./proveedores.js";
import { MAX_MB_DOCUMENTO, tamanoLegible, validarArchivo } from "./dispositivos.js";

const RECURSO = "internet/enlaces";
const normalizar = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const opciones = (filas, llave, texto = (f) => f.descripcion) => filas.map((f) => ({ valor: f[llave], texto: texto(f) }));

/* =====================================================================
   Cálculo de la red (las mismas reglas y mensajes que la API y la base)
   ===================================================================== */
const OCTETO = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const MENSAJE_PREFIJO = "La dirección de red debe llevar el prefijo con la barra (ejemplo: 200.10.20.8/29).";
const MENSAJE_RED = "La dirección de red no es una dirección IPv4 válida (ejemplo: 200.10.20.8/29).";
const MENSAJE_MASCARA = "La máscara no es una máscara de red válida (ejemplo: 255.255.255.248).";
const MENSAJE_GATEWAY = "El gateway no es una dirección IPv4 válida (ejemplo: 200.10.20.9).";
const MENSAJE_BROADCAST = "El broadcast no es una dirección IPv4 válida (ejemplo: 200.10.20.15).";

const sinEspacios = (t) => String(t ?? "").replace(/\s+/g, "");

/** "200.10.20.8" -> número, o null si no es una IPv4 */
function ipANumero(texto) {
  const partes = sinEspacios(texto).split(".");
  if (partes.length !== 4 || !partes.every((p) => OCTETO.test(p))) return null;
  return partes.reduce((n, p) => n * 256 + Number(p), 0);
}
const numeroAIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");
const mascaraDe = (prefijo) => (prefijo === 0 ? 0 : (0xFFFFFFFF << (32 - prefijo)) >>> 0);
function prefijoDe(mascara) {
  for (let p = 0; p <= 32; p += 1) if (mascaraDe(p) === mascara) return p;
  return null;
}

/** Separa "200.10.20.8/29" en { ip, prefijo }; sin barra, prefijo = null. */
function partesRed(texto) {
  const t = sinEspacios(texto);
  const m = t.match(/^([^/]*)\/(\d{1,2})$/);
  return m ? { ip: m[1], prefijo: Number(m[2]) } : { ip: t, prefijo: null };
}

/**
 * Revisa la red como la API: { datos, errores, info }.
 * datos: lo que se guarda (máscara y broadcast calculados si no vienen).
 * info: la red calculada aunque haya errores en el gateway o el broadcast.
 */
export function revisarRed(red, mascara, gateway, broadcast) {
  red = sinEspacios(red); mascara = sinEspacios(mascara);
  gateway = sinEspacios(gateway); broadcast = sinEspacios(broadcast);
  const error = (campo, texto, info = null) => ({ datos: null, errores: { [campo]: texto }, info });

  let { ip, prefijo } = partesRed(red);
  let mask = null;
  if (prefijo === null) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || !mascara) return error("direccion_red", MENSAJE_PREFIJO);
    mask = ipANumero(mascara);
    prefijo = mask === null ? null : prefijoDe(mask);
    if (prefijo === null) return error("mascara_red", MENSAJE_MASCARA);
  } else if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    return error("direccion_red", MENSAJE_PREFIJO);
  }
  const direccion = ipANumero(ip);
  if (direccion === null) return error("direccion_red", MENSAJE_RED);
  if (prefijo < 8 || prefijo > 32) return error("direccion_red", "El prefijo de la red debe estar entre /8 y /32.");

  mask = mascaraDe(prefijo);
  const neta = (direccion & mask) >>> 0;
  const ultima = (neta | (~mask >>> 0)) >>> 0;
  const textoRed = `${numeroAIp(neta)}/${prefijo}`;
  const info = {
    prefijo, red: textoRed, mascara: numeroAIp(mask), total: 2 ** (32 - prefijo),
    broadcast: prefijo <= 30 ? numeroAIp(ultima) : null,
    primera: numeroAIp(prefijo <= 30 ? neta + 1 : neta),
    ultima: numeroAIp(prefijo <= 30 ? ultima - 1 : ultima),
    sugerido: prefijo <= 31 ? numeroAIp(prefijo <= 30 ? neta + 1 : neta) : "",
  };
  if (neta !== direccion) return error("direccion_red", `La dirección de red debe ser la primera de la red: ${textoRed}.`, info);
  if (mascara && ipANumero(mascara) !== mask) {
    return error("mascara_red", `La máscara no corresponde al prefijo /${prefijo}: debe ser ${info.mascara}.`, info);
  }
  if (broadcast) {
    if (prefijo > 30) return error("broadcast_red", `Una red /${prefijo} no tiene broadcast: deje el campo vacío.`, info);
    if (ipANumero(broadcast) === null) return error("broadcast_red", MENSAJE_BROADCAST, info);
    if (ipANumero(broadcast) !== ultima) return error("broadcast_red", `El broadcast de la red ${textoRed} es ${info.broadcast}.`, info);
  }
  let gw = null;
  if (gateway) {
    gw = ipANumero(gateway);
    if (gw === null) return error("gateway_red", MENSAJE_GATEWAY, info);
    if (prefijo === 32) {
      if (gw === neta) return error("gateway_red", "En una red /32 el gateway es otra dirección, no la misma del enlace.", info);
    } else if (((gw & mask) >>> 0) !== neta) {
      return error("gateway_red", `El gateway debe estar dentro de la red ${textoRed}: de ${info.primera} a ${info.ultima}.`, info);
    } else if (prefijo <= 30 && (gw === neta || gw === ultima)) {
      return error("gateway_red", "El gateway no puede ser la dirección de la red ni la de broadcast.", info);
    }
  }
  return {
    datos: {
      direccion_red: textoRed, mascara_red: info.mascara,
      gateway_red: gw === null ? null : numeroAIp(gw), broadcast_red: info.broadcast,
    },
    errores: {},
    info,
  };
}

/** Texto corto de cuántas direcciones tiene la red y cuáles son para equipos. */
function resumenRed(info) {
  if (!info) return "";
  if (info.prefijo === 32) return "Una sola dirección. El gateway, si lo hay, es otra dirección fuera de la red.";
  if (info.prefijo === 31) return `2 direcciones, las dos para equipos: ${info.primera} y ${info.ultima}. Es un enlace punto a punto, sin broadcast.`;
  const utiles = info.total - 2;
  return `${info.total.toLocaleString("es-CR")} direcciones, ${utiles.toLocaleString("es-CR")} para equipos: de ${info.primera} a ${info.ultima}.`;
}

/* =====================================================================
   Datos compartidos
   ===================================================================== */
async function datosBase(idProveedorActual = null) {
  const [proveedores, edificios] = await Promise.all([
    api("proveedores/", { query: { activo: true } }), filasCatalogo("edificios"),
  ]);
  const lista = [...proveedores];
  // El proveedor de un enlace que se edita puede estar inactivo: se agrega para no perderlo
  if (idProveedorActual && !lista.some((p) => p.id === idProveedorActual)) {
    try { lista.push({ ...(await api(ruta("proveedores", idProveedorActual))), inactivo: true }); } catch { /* sin él */ }
  }
  lista.sort((a, b) => nombreCompleto(a).localeCompare(nombreCompleto(b), "es"));
  return { proveedores: lista, edificios: [...edificios].sort((a, b) => a.descripcion.localeCompare(b.descripcion, "es")) };
}

/** Los mensajes de la base (SIGNAL) se muestran en el campo que corresponde. */
function precisarError(e) {
  if (Object.keys(e.campos || {}).length) return e;
  const m = e.message || "";
  if (/fk_internet_servicios_predio/.test(e.db || "")) e.campos = { id_predio: "El edificio elegido ya no existe. Actualice la página." };
  else if (/fk_internet_servicios_proveedor/.test(e.db || "")) e.campos = { id_proveedor: "El proveedor elegido ya no existe. Actualice la página." };
  else if (/identificación de servicio|identificación del servicio/i.test(m)) e.campos = { id_servicio: m };
  else if (/proveedor/i.test(m)) e.campos = { id_proveedor: m };
  else if (/gateway/i.test(m)) e.campos = { gateway_red: m };
  else if (/broadcast/i.test(m)) e.campos = { broadcast_red: m };
  else if (/máscara/i.test(m)) e.campos = { mascara_red: m };
  else if (/red|prefijo/i.test(m)) e.campos = { direccion_red: m };
  return e;
}

const tituloEnlace = (e) => `Servicio ${e.id_servicio}`;

/* =====================================================================
   Inicio del módulo
   ===================================================================== */
export async function vistaInicioInternet(cont, _params, ctx) {
  ctx.migas([{ texto: "Inicio" }]);
  cont.innerHTML = `
    <div class="saludo">
      <h1>Enlaces de internet</h1>
      <p>Servicios de internet de la municipalidad: el proveedor, la identificación del servicio y del suscriptor, la red con su máscara, gateway y broadcast, el edificio donde está cada enlace y sus archivos de configuración, infografías y notas.</p>
    </div>
    ${ctx.esAdmin ? "" : `<div class="aviso aviso--ocre" style="margin-top:18px">${icono("candado")}<span>Su rol permite consultar los enlaces y descargar sus archivos. Los cambios los hace un administrador.</span></div>`}
    <div id="resumen-internet">${cargandoHTML()}</div>
    <div class="dos-columnas">
      <section class="panel">
        <div class="panel__cabeza"><div><h2>Enlaces por edificio</h2></div><a class="btn btn--fantasma btn--sm" href="#/internet/enlaces">Ver todos</a></div>
        <div id="por-edificio">${cargandoHTML()}</div>
      </section>
      <section class="panel">
        <div class="panel__cabeza"><h2>Accesos rápidos</h2></div>
        <ul class="atajos">${atajosInternet(ctx).join("")}</ul>
      </section>
    </div>
    ${ctx.esAdmin ? `
    <section class="panel" style="margin-top:20px">
      <div class="panel__cabeza"><div><h2>Actividad reciente</h2><p>Últimos cambios a los enlaces.</p></div><a class="btn btn--fantasma btn--sm" href="#/internet/auditoria">Ver toda la auditoría</a></div>
      <div class="panel__cuerpo" id="actividad-internet"></div>
    </section>` : ""}`;

  if (ctx.esAdmin) {
    feedAuditoria(cont.querySelector("#actividad-internet"), { tabla: "internet_servicios" }, {
      limite: 8, paginar: false, vacio: "Todavía no hay cambios en los enlaces.",
    }).catch((e) => { cont.querySelector("#actividad-internet").innerHTML = errorHTML(e.message); });
  }

  const enlaces = await api(`${RECURSO}/`);
  if (!ctx.vigente()) return;
  const proveedores = new Set(enlaces.map((e) => e.id_proveedor));
  const edificios = new Map();
  for (const e of enlaces) {
    const g = edificios.get(e.id_predio) || { id_predio: e.id_predio, edificio: e.edificio, enlaces: [], proveedores: new Set() };
    g.enlaces.push(e);
    g.proveedores.add(e.proveedor);
    edificios.set(e.id_predio, g);
  }
  const archivos = enlaces.reduce((s, e) => s + (Number(e.cantidad_archivos) || 0), 0);
  cont.querySelector("#resumen-internet").outerHTML = `
    <nav class="resumen" aria-label="Resumen de los enlaces">
      <a href="#/internet/enlaces"><b>${enlaces.length}</b><span>${enlaces.length === 1 ? "Enlace registrado" : "Enlaces registrados"}</span></a>
      <a href="#/internet/enlaces"><b>${proveedores.size}</b><span>${proveedores.size === 1 ? "Proveedor" : "Proveedores"}</span></a>
      <a href="#/internet/enlaces"><b>${edificios.size}</b><span>${edificios.size === 1 ? "Edificio con internet" : "Edificios con internet"}</span></a>
      <a href="#/internet/enlaces"><b>${archivos}</b><span>${archivos === 1 ? "Archivo" : "Archivos"}</span></a>
    </nav>`;

  const caja = cont.querySelector("#por-edificio");
  if (!enlaces.length) {
    caja.innerHTML = vacioHTML({
      icono: "web", titulo: "Todavía no hay enlaces",
      boton: ctx.esAdmin ? `<a class="btn btn--primario" href="#/internet/enlaces/nuevo">${icono("mas")}Registrar el primero</a>` : "",
    });
    return;
  }
  const grupos = [...edificios.values()].sort((a, b) => b.enlaces.length - a.enlaces.length || a.edificio.localeCompare(b.edificio, "es"));
  caja.innerHTML = tablaHTML({
    clicable: true,
    filas: grupos,
    columnas: [
      { titulo: "Edificio", html: (g) => `${esc(g.edificio)}<span class="secundario">${esc([...g.proveedores].join(", "))}</span>` },
      { titulo: "Enlaces", clase: "col-numero", html: (g) => String(g.enlaces.length) },
    ],
  });
  caja.addEventListener("click", (ev) => {
    const r = eventoFila(ev, grupos);
    if (r) location.hash = `#/internet/enlaces?id_predio=${r.fila.id_predio}`;
  });
}

function atajosInternet(ctx) {
  const item = (href, ic, titulo, texto) =>
    `<li><a href="${href}">${icono(ic)}<span><strong>${esc(titulo)}</strong><small>${esc(texto)}</small></span>${icono("derecha")}</a></li>`;
  return [
    ctx.esAdmin
      ? item("#/internet/enlaces/nuevo", "mas", "Registrar un enlace", "Con la red, el gateway y el broadcast calculados")
      : item("#/internet/enlaces", "web", "Buscar un enlace", "Por servicio, suscriptor, proveedor, edificio o una IP"),
    item("#/internet/enlaces", "buscar", "¿De qué enlace es una IP?", "Escriba la IP en el buscador de la lista"),
    item("#/internet/catalogos/tipos-documentos", "documento", "Tipos de archivo", "Configuración, infografía de red, nota…"),
    item("#/red/edificios", "edificio", "Edificios", "Se administran en Equipos municipales"),
    item("#/proveedores", "proveedor", "Proveedores", "Se administran en Usuarios y proveedores"),
  ];
}

/* =====================================================================
   Lista de enlaces
   ===================================================================== */
const FILTROS_LISTA = ["buscar", "id_proveedor", "id_predio"];
const COLUMNAS_CSV = [
  ["N.º interno", (e) => e.id], ["Identificación del servicio", (e) => e.id_servicio], ["Proveedor", (e) => e.proveedor],
  ["Identificación del suscriptor", (e) => e.id_suscriptor], ["Dirección de red", (e) => e.direccion_red],
  ["Máscara", (e) => e.mascara_red], ["Gateway", (e) => e.gateway_red], ["Broadcast", (e) => e.broadcast_red],
  ["Edificio", (e) => e.edificio], ["Ubicación en el edificio", (e) => e.ubicacion], ["Archivos", (e) => e.cantidad_archivos],
  ["Registrado", (e) => fecha(e.creado_en)], ["Última modificación", (e) => fecha(e.actualizado_en)],
];

export async function vistaEnlaces(cont, _params, ctx) {
  ctx.migas([{ texto: "Enlaces" }]);
  const q = ctx.query || new URLSearchParams();
  cont.innerHTML = `
    <div class="encabezado">
      <div>
        <h1>Enlaces</h1>
        <p>Servicios de internet con su proveedor, su red y el edificio donde están. Para saber de qué enlace es una dirección IP, escríbala en el buscador.</p>
      </div>
      <div class="encabezado__acciones">
        <button type="button" class="btn btn--secundario" data-exportar disabled title="Descarga los enlaces de la lista, con los filtros aplicados">${icono("descargar")}Exportar (CSV)</button>
        ${ctx.esAdmin ? `<a class="btn btn--primario" href="#/internet/enlaces/nuevo">${icono("mas")}Nuevo enlace</a>` : ""}
      </div>
    </div>
    <section class="panel">
      <form class="filtros" role="search" id="filtros-enlaces">
        <div class="campo campo--buscar">
          <label for="en-buscar">Buscar</label>
          <div class="buscador">${icono("buscar")}<input id="en-buscar" name="buscar" type="search" placeholder="Servicio, suscriptor, red, gateway, proveedor, edificio o una IP" autocomplete="off"></div>
        </div>
        <div class="campo campo--ancho"><label for="en-proveedor">Proveedor</label><select id="en-proveedor" name="id_proveedor"><option value="">Todos</option></select></div>
        <div class="campo campo--ancho"><label for="en-edificio">Edificio</label><select id="en-edificio" name="id_predio"><option value="">Todos</option></select></div>
        <span class="filtros__total" id="total-enlaces" aria-live="polite"></span>
      </form>
      <div data-aviso-ip hidden></div>
      <div id="lista-enlaces">${cargandoHTML()}</div>
    </section>`;

  const form = cont.querySelector("#filtros-enlaces");
  const lista = cont.querySelector("#lista-enlaces");
  const total = cont.querySelector("#total-enlaces");
  const avisoIp = cont.querySelector("[data-aviso-ip]");
  const exportar = cont.querySelector("[data-exportar]");
  let filas = [];

  const [proveedores, edificios] = await Promise.all([
    api("proveedores/", { query: { activo: "" } }), filasCatalogo("edificios"),
  ]);
  if (!ctx.vigente()) return;
  const opcionesHTML = (ops) => ops.map((o) => `<option value="${esc(o.valor)}">${esc(o.texto)}</option>`).join("");
  form.id_proveedor.insertAdjacentHTML("beforeend", opcionesHTML(opciones(
    [...proveedores].sort((a, b) => nombreCompleto(a).localeCompare(nombreCompleto(b), "es")), "id", nombreCompleto)));
  form.id_predio.insertAdjacentHTML("beforeend", opcionesHTML(opciones(
    [...edificios].sort((a, b) => a.descripcion.localeCompare(b.descripcion, "es")), "id_predio")));
  for (const nombre of FILTROS_LISTA) if (q.has(nombre)) form[nombre].value = q.get(nombre);

  let consulta = 0;
  async function cargar() {
    const esta = ++consulta;
    const query = Object.fromEntries(FILTROS_LISTA.map((n) => [n, form[n].value.trim()]));
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== "")).toString();
    history.replaceState(null, "", `#/internet/enlaces${qs ? `?${qs}` : ""}`);
    lista.innerHTML = cargandoHTML();
    exportar.disabled = true;
    try {
      filas = await api(`${RECURSO}/`, { query });
    } catch (e) {
      if (esta === consulta) { filas = []; lista.innerHTML = `<div class="panel__cuerpo">${errorHTML(e.message)}</div>`; }
      return;
    }
    if (esta !== consulta || !ctx.vigente()) return;
    total.textContent = `${filas.length} ${filas.length === 1 ? "enlace" : "enlaces"}`;
    exportar.disabled = !filas.length;

    // Búsqueda de una IP: se dice en qué red está
    const ip = ipANumero(query.buscar) !== null ? sinEspacios(query.buscar) : null;
    const contienen = ip ? filas.filter((e) => {
      const { ip: red, prefijo } = partesRed(e.direccion_red);
      return prefijo !== null && ((ipANumero(ip) & mascaraDe(prefijo)) >>> 0) === ipANumero(red);
    }) : [];
    avisoIp.hidden = !ip;
    if (ip) {
      avisoIp.innerHTML = `<div class="aviso ${contienen.length ? "aviso--info" : "aviso--ocre"} aviso--ip">${icono(contienen.length ? "web" : "alerta")}<span>${contienen.length
        ? `La dirección <strong class="dato-mono">${esc(ip)}</strong> está en la red de ${contienen.map((e) => `<a href="#/internet/enlaces/${e.id}">${esc(tituloEnlace(e))} (${esc(e.direccion_red)})</a>`).join(", ")}.`
        : `La dirección <strong class="dato-mono">${esc(ip)}</strong> no está en la red de ningún enlace registrado${filas.length ? "; abajo están los que la mencionan en otro dato" : ""}.`}</span></div>`;
    }

    if (!filas.length) {
      const hayFiltros = FILTROS_LISTA.some((n) => form[n].value);
      lista.innerHTML = vacioHTML({
        icono: "web",
        titulo: hayFiltros ? "Ningún enlace coincide con la búsqueda" : "Todavía no hay enlaces",
        texto: hayFiltros ? "Pruebe con otro texto o quite los filtros." : "",
        boton: ctx.esAdmin && !hayFiltros ? `<a class="btn btn--primario" href="#/internet/enlaces/nuevo">${icono("mas")}Registrar el primero</a>` : "",
      });
      return;
    }

    lista.innerHTML = tablaHTML({
      clicable: true,
      filas,
      columnas: [
        {
          titulo: "Servicio",
          html: (e) => `<strong class="sin-cortar">${esc(e.id_servicio)}</strong><span class="secundario">${e.id_suscriptor ? `Suscriptor ${esc(e.id_suscriptor)}` : "Sin suscriptor"}</span>`,
        },
        {
          titulo: "Proveedor",
          html: (e) => `<a href="#/proveedores/${e.id_proveedor}">${esc(e.proveedor)}</a>${e.proveedor_activo ? "" : `<span class="secundario">Proveedor inactivo</span>`}`,
        },
        {
          titulo: "Red",
          html: (e) => `<span class="dato-mono">${esc(e.direccion_red)}</span><span class="secundario dato-mono">${esc(e.mascara_red)}</span>`,
        },
        {
          titulo: "Gateway", clase: "col-opcional",
          html: (e) => (e.gateway_red ? `<span class="dato-mono">${esc(e.gateway_red)}</span>` : `<span class="secundario">—</span>`)
            + (e.broadcast_red ? `<span class="secundario dato-mono">Broadcast ${esc(e.broadcast_red)}</span>` : ""),
        },
        { titulo: "Ubicación", clase: "col-opcional", html: (e) => `${esc(e.edificio)}<span class="secundario">${esc(e.ubicacion || "")}</span>` },
        {
          titulo: "Archivos", clase: "col-opcional col-numero",
          html: (e) => (e.cantidad_archivos ? `${icono("documento", "ic--sm")} ${e.cantidad_archivos}` : `<span class="secundario">—</span>`),
        },
      ],
    });
  }

  lista.addEventListener("click", (ev) => {
    const r = eventoFila(ev, filas);
    if (r && !ev.target.closest("a")) location.hash = `#/internet/enlaces/${r.fila.id}`;
  });
  exportar.addEventListener("click", () => {
    if (!filas.length) return;
    descargarTexto(textoCsv([COLUMNAS_CSV.map(([t]) => t), ...filas.map((e) => COLUMNAS_CSV.map(([, f]) => f(e) ?? ""))]),
      `enlaces_internet_${marcaArchivo()}.csv`);
    toast(`Se descargó el archivo con ${filas.length} ${filas.length === 1 ? "enlace" : "enlaces"}.`);
  });
  form.addEventListener("submit", (ev) => { ev.preventDefault(); cargar(); });
  form.buscar.addEventListener("input", debounce(cargar, 300));
  ["id_proveedor", "id_predio"].forEach((n) => form[n].addEventListener("change", cargar));

  await cargar();
}

/* =====================================================================
   Formulario del enlace (crear y editar)
   ===================================================================== */
function formularioHTML(base, v = {}) {
  const sel = (actual, valor) => (String(actual ?? "") === String(valor) ? " selected" : "");
  const opProveedores = base.proveedores.map((p) => `<option value="${p.id}"${sel(v.id_proveedor, p.id)}>${esc(nombreCompleto(p))}${p.inactivo ? " (inactivo)" : ""}</option>`).join("");
  const opEdificios = base.edificios.map((e) => `<option value="${e.id_predio}"${sel(v.id_predio, e.id_predio)}>${esc(e.descripcion)}</option>`).join("");
  const texto = (nombre, etiqueta, { max, req = false, ayuda = "", placeholder = "", mono = false, mayus = false } = {}) => `
    <div class="campo" data-campo="${nombre}">
      <label for="f-${nombre}">${esc(etiqueta)}${req ? ` <span class="req" aria-hidden="true">*</span>` : ""}</label>
      <input id="f-${nombre}" name="${nombre}" type="text" value="${esc(v[nombre] ?? "")}"${max ? ` maxlength="${max}"` : ""}${req ? " required" : ""}
        ${placeholder ? `placeholder="${esc(placeholder)}"` : ""} autocomplete="off" spellcheck="false"${mono || mayus ? ` class="${[mono ? "dato-mono" : "", mayus ? "mayus" : ""].join(" ").trim()}"` : ""}>
      ${ayuda ? `<p class="ayuda">${esc(ayuda)}</p>` : ""}<p class="error-campo" hidden></p>
    </div>`;
  return `
    <section class="seccion-form">
      <h3>${icono("web")}Servicio</h3>
      <p>La identificación que le da el proveedor al servicio y la del suscriptor (el contrato o cliente). El número interno lo pone el sistema.</p>
      <div class="rejilla">
        ${texto("id_servicio", "Identificación del servicio", { max: 50, req: true, placeholder: "FO-500-0001", mayus: true, ayuda: "No se repite entre los enlaces del mismo proveedor." })}
        <div class="campo" data-campo="id_proveedor">
          <label for="f-id_proveedor">Proveedor <span class="req" aria-hidden="true">*</span></label>
          <select id="f-id_proveedor" name="id_proveedor" required><option value="">Seleccione…</option>${opProveedores}</select>
          <p class="ayuda">Si no aparece, regístrelo en Usuarios y proveedores.</p><p class="error-campo" hidden></p>
        </div>
        ${texto("id_suscriptor", "Identificación del suscriptor", { max: 50, placeholder: "Número de cliente o contrato", mayus: true })}
      </div>
    </section>
    <section class="seccion-form">
      <h3>${icono("red")}Red</h3>
      <p>Escriba la red con la barra y el prefijo (por ejemplo 200.10.20.8/29), o la red y su máscara: el sistema calcula lo demás y sugiere el gateway. Todo se puede cambiar.</p>
      <div class="rejilla">
        ${texto("direccion_red", "Dirección de red", { max: 40, req: true, placeholder: "200.10.20.8/29", mono: true })}
        ${texto("mascara_red", "Máscara", { max: 40, placeholder: "255.255.255.248", mono: true })}
        ${texto("gateway_red", "Gateway", { max: 40, placeholder: "200.10.20.9", mono: true, ayuda: "Opcional." })}
        ${texto("broadcast_red", "Broadcast", { max: 40, placeholder: "200.10.20.15", mono: true, ayuda: "Las redes /31 y /32 no tienen." })}
      </div>
      <div class="calculo-red" data-calculo aria-live="polite" hidden></div>
    </section>
    <section class="seccion-form">
      <h3>${icono("edificio")}Ubicación</h3>
      <p>El edificio donde llega el enlace y dónde está dentro de él.</p>
      <div class="rejilla">
        <div class="campo" data-campo="id_predio">
          <label for="f-id_predio">Edificio <span class="req" aria-hidden="true">*</span></label>
          <select id="f-id_predio" name="id_predio" required><option value="">Seleccione…</option>${opEdificios}</select>
          <p class="ayuda">Los edificios se administran en Equipos municipales.</p><p class="error-campo" hidden></p>
        </div>
        ${texto("ubicacion", "Ubicación en el edificio", { max: 255, placeholder: "Cuarto de telecomunicaciones, rack 1", mayus: true })}
      </div>
    </section>`;
}

/**
 * Cálculo en vivo: al escribir la red con prefijo se llenan la máscara, el
 * broadcast y el gateway sugerido; al escribir la máscara se pone el
 * prefijo en la red. Un campo que la persona cambió a mano no se toca.
 */
function enlazarCalculo(form) {
  const [red, mascara, gateway, broadcast] = ["direccion_red", "mascara_red", "gateway_red", "broadcast_red"]
    .map((n) => form.elements.namedItem(n));
  const caja = form.querySelector("[data-calculo]");
  // Cada campo calculado recuerda el último valor que puso el sistema
  const automatico = (el) => el.value.trim() === "" || el.value.trim() === (el.dataset.auto || "");
  const poner = (el, valor) => {
    if (!automatico(el)) return;
    el.value = valor;
    el.dataset.auto = valor;
  };

  // Al editar un enlace: lo que ya coincide con el cálculo se puede recalcular
  const inicial = revisarRed(red.value, "", "", "").info;
  if (inicial) {
    if (mascara.value === inicial.mascara) mascara.dataset.auto = mascara.value;
    if (broadcast.value === (inicial.broadcast || "")) broadcast.dataset.auto = broadcast.value;
    if (gateway.value === inicial.sugerido) gateway.dataset.auto = gateway.value;
  }

  function pintar() {
    const r = revisarRed(red.value, mascara.value, gateway.value, broadcast.value);
    // El error que ya se corrigió se quita mientras se escribe
    for (const el of [red, mascara, gateway, broadcast]) {
      const contenedor = el.closest("[data-campo]");
      if (contenedor.classList.contains("con-error") && r.errores[el.name] !== contenedor.querySelector(".error-campo").textContent) {
        contenedor.classList.remove("con-error");
        contenedor.querySelector(".error-campo").hidden = true;
      }
    }
    const info = r.info;
    caja.hidden = !info;
    if (!info) return r;
    const errorRed = r.errores.direccion_red;
    caja.innerHTML = `
      <div class="calculo-red__datos">
        <span><small>Red</small><b class="dato-mono">${esc(info.red)}</b></span>
        <span><small>Máscara</small><b class="dato-mono">${esc(info.mascara)}</b></span>
        <span><small>Broadcast</small><b class="dato-mono">${esc(info.broadcast || "No tiene")}</b></span>
        <span><small>Gateway sugerido</small><b class="dato-mono">${esc(info.sugerido || "Fuera de la red")}</b></span>
      </div>
      <p>${esc(resumenRed(info))}</p>
      ${errorRed && /primera de la red/.test(errorRed)
        ? `<p class="calculo-red__corregir">${icono("alerta", "ic--sm")}<span>${esc(errorRed)}</span>
           <button type="button" class="btn btn--secundario btn--sm" data-usar-red="${esc(info.red)}">Usar ${esc(info.red)}</button></p>` : ""}`;
    return r;
  }

  function recalcular() {
    const { ip, prefijo } = partesRed(red.value);
    if (prefijo !== null && prefijo >= 8 && prefijo <= 32 && ipANumero(ip) !== null) {
      const info = revisarRed(`${ip}/${prefijo}`, "", "", "").info;
      if (info) {
        poner(mascara, info.mascara);
        poner(broadcast, info.broadcast || "");
        poner(gateway, info.sugerido);
      }
    }
    pintar();
  }

  red.addEventListener("input", recalcular);
  mascara.addEventListener("input", () => {
    // Máscara válida: el prefijo de la red se cambia para que coincida
    mascara.dataset.auto = "";
    const n = ipANumero(mascara.value);
    const prefijo = n === null ? null : prefijoDe(n);
    const { ip } = partesRed(red.value);
    if (prefijo !== null && prefijo >= 8 && ipANumero(ip) !== null) {
      red.value = `${ip}/${prefijo}`;
      mascara.dataset.auto = mascara.value.trim();
      recalcular();
      return;
    }
    pintar();
  });
  [gateway, broadcast].forEach((el) => el.addEventListener("input", pintar));

  // Cada error se muestra en su campo al salir de él
  form.addEventListener("focusout", (ev) => {
    if (![red, mascara, gateway, broadcast].includes(ev.target)) return;
    if (!red.value.trim()) return;
    const r = pintar();
    for (const el of [red, mascara, gateway, broadcast]) {
      const contenedor = el.closest("[data-campo]");
      const p = contenedor.querySelector(".error-campo");
      const texto = r.errores[el.name] || "";
      contenedor.classList.toggle("con-error", !!texto);
      p.textContent = texto;
      p.hidden = !texto;
    }
  });
  caja.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-usar-red]");
    if (!b) return;
    red.value = b.dataset.usarRed;
    recalcular();
    red.focus();
  });
  pintar();
}

/** Lee el formulario y revisa la red; lanza ErrorApi con los campos que fallan. */
function leerEnlace(form) {
  const v = (n) => form.elements.namedItem(n).value.trim();
  const errores = {};
  if (!v("id_servicio")) errores.id_servicio = "Escriba la identificación del servicio.";
  if (!v("id_proveedor")) errores.id_proveedor = "Elija el proveedor.";
  if (!v("id_predio")) errores.id_predio = "Elija el edificio.";
  const red = revisarRed(v("direccion_red"), v("mascara_red"), v("gateway_red"), v("broadcast_red"));
  if (!v("direccion_red")) errores.direccion_red = "Escriba la dirección de red con el prefijo (ejemplo: 200.10.20.8/29).";
  else Object.assign(errores, red.errores);
  if (Object.keys(errores).length) throw new ErrorApi("", 400, errores);
  return {
    id_servicio: v("id_servicio").toUpperCase(),
    id_proveedor: Number(v("id_proveedor")),
    id_suscriptor: v("id_suscriptor").toUpperCase() || null,
    ...red.datos,
    id_predio: Number(v("id_predio")),
    ubicacion: v("ubicacion").toUpperCase() || null,
  };
}

export async function vistaEnlaceNuevo(cont, _params, ctx) {
  ctx.migas([{ texto: "Enlaces", href: "#/internet/enlaces" }, { texto: "Nuevo enlace" }]);
  cont.innerHTML = cargandoHTML();
  const [base, tiposDoc] = await Promise.all([datosBase(), filasCatalogo("tipos-documentos")]);
  if (!ctx.vigente()) return;
  const opcionesDoc = opcionesTipoHTML(tiposDoc);

  cont.innerHTML = `
    <a class="volver" href="#/internet/enlaces">${icono("atras")}Volver a enlaces</a>
    <div class="encabezado"><div><h1>Nuevo enlace</h1><p>Los campos con * son obligatorios.</p></div></div>
    <form class="panel" id="form-enlace" novalidate>
      <div class="panel__cuerpo">
        <div data-error hidden style="margin-bottom:18px"></div>
        ${formularioHTML(base)}
        <section class="seccion-form">
          <h3>${icono("documento")}Archivos</h3>
          <p>Opcional. Configuración de red, infografías de red y notas, hasta ${MAX_MB_DOCUMENTO / 1024} GB cada uno. También se pueden subir después desde la ficha.</p>
          <div class="repetible" data-repetible="archivos">
            <div class="repetible__filas"></div>
            <div><button type="button" class="btn btn--fantasma btn--sm" data-agregar-archivo>${icono("mas")}Agregar archivo</button></div>
          </div>
        </section>
      </div>
      <div class="panel__pie">
        <span class="progreso-texto" data-progreso aria-live="polite"></span>
        <a class="btn btn--secundario" href="#/internet/enlaces">Cancelar</a>
        <button class="btn btn--primario" type="submit">${icono("check")}Registrar enlace</button>
      </div>
    </form>`;

  const form = cont.querySelector("#form-enlace");
  const caja = form.querySelector("[data-error]");
  const filasArchivo = form.querySelector('[data-repetible="archivos"] .repetible__filas');
  enlazarCalculo(form);

  let contador = 0;
  form.addEventListener("click", (ev) => {
    if (ev.target.closest("[data-agregar-archivo]")) {
      contador += 1;
      const fila = document.createElement("div");
      fila.className = "repetible__fila repetible__fila--2";
      fila.innerHTML = `
        <div class="campo"><label for="ar-tipo-${contador}">Tipo</label><select id="ar-tipo-${contador}" data-k="id_doc" required><option value="">Seleccione…</option>${opcionesDoc}</select></div>
        <div class="campo" data-campo="ar-${contador}"><label for="ar-archivo-${contador}">Archivo</label><input id="ar-archivo-${contador}" data-k="archivo" type="file" class="control-archivo" required><p class="error-campo" hidden></p></div>
        <button type="button" class="btn-icono btn-icono--peligro" data-quitar-archivo aria-label="Quitar archivo">${icono("cerrar")}</button>`;
      filasArchivo.appendChild(fila);
      fila.querySelector("select").focus();
    }
    const quitar = ev.target.closest("[data-quitar-archivo]");
    if (quitar) quitar.closest(".repetible__fila").remove();
  });

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    limpiarErrores(form);
    caja.hidden = true;
    let datos;
    const archivos = [];
    try {
      datos = leerEnlace(form);
    } catch (e) {
      mostrarErrores(form, e, caja);
      return;
    }
    const erroresArchivo = {};
    filasArchivo.querySelectorAll(".repetible__fila").forEach((fila) => {
      const input = fila.querySelector('[data-k="archivo"]');
      const tipo = fila.querySelector('[data-k="id_doc"]').value;
      const problema = !input.files[0] ? "Elija el archivo o quite la fila." : !tipo ? "Elija el tipo del archivo." : validarArchivo(input.files[0]);
      if (problema) erroresArchivo[input.closest(".campo").dataset.campo] = problema;
      else archivos.push({ id_doc: tipo, archivo: input.files[0] });
    });
    if (Object.keys(erroresArchivo).length) {
      mostrarErrores(form, new ErrorApi("", 400, erroresArchivo), caja);
      return;
    }

    const boton = form.querySelector("[type=submit]");
    const progreso = form.querySelector("[data-progreso]");
    botonCargando(boton, true);
    let creado;
    try {
      creado = await api(`${RECURSO}/`, { metodo: "POST", datos });
    } catch (e) {
      botonCargando(boton, false);
      if (!(e instanceof ErrorApi)) throw e;
      mostrarErrores(form, precisarError(e), caja);
      return;
    }
    const fallos = [];
    for (const [i, a] of archivos.entries()) {
      const fd = new FormData();
      fd.append("id_doc", a.id_doc);
      fd.append("archivo", a.archivo);
      try {
        await apiSubir(ruta(RECURSO, creado.id, "archivos"), fd, {
          alProgreso: (p) => { progreso.textContent = `Subiendo archivo ${i + 1} de ${archivos.length}: ${Math.round(p * 100)} %`; },
        });
      } catch (e) {
        fallos.push(`${a.archivo.name}: ${e.message}`);
      }
    }
    toast(`Se registró el enlace ${tituloEnlace(creado)} (${creado.direccion_red}).`);
    if (fallos.length) toast(`Algunos archivos no se subieron. ${fallos.join(" ")}`, "error");
    location.hash = `#/internet/enlaces/${creado.id}${archivos.length ? "/archivos" : ""}`;
  });
}

/* =====================================================================
   Ficha del enlace
   ===================================================================== */
const PESTANAS = [
  { clave: "datos", titulo: "Datos generales", icono: "web" },
  { clave: "archivos", titulo: "Archivos", icono: "documento" },
  { clave: "historial", titulo: "Historial", icono: "historial", soloAdmin: true },
];

export async function vistaEnlace(cont, [id, pestanaInicial], ctx) {
  ctx.migas([{ texto: "Enlaces", href: "#/internet/enlaces" }]);
  cont.innerHTML = cargandoHTML();
  const e = await api(ruta(RECURSO, id));
  if (!ctx.vigente()) return;
  ctx.migas([{ texto: "Enlaces", href: "#/internet/enlaces" }, { texto: `${tituloEnlace(e)} · ${e.direccion_red}` }]);

  const base = `#/internet/enlaces/${e.id}`;
  const pestanas = PESTANAS.filter((t) => !t.soloAdmin || ctx.esAdmin);
  let actual = pestanas.find((t) => t.clave === pestanaInicial)?.clave || "datos";
  const recargar = (pestana = actual) => vistaEnlace(cont, [String(e.id), pestana], ctx);

  cont.innerHTML = `
    <a class="volver" href="#/internet/enlaces">${icono("atras")}Volver a enlaces</a>
    <div class="ficha">
      <span class="insignia-tipo insignia-tipo--grande insignia-tipo--internet" aria-hidden="true">${icono("web")}</span>
      <div class="ficha__texto">
        <h1>${esc(tituloEnlace(e))}</h1>
        <div class="ficha__datos">
          <a class="ficha__dato-icono" href="#/proveedores/${e.id_proveedor}" title="Proveedor">${icono("proveedor", "ic--sm")}${esc(e.proveedor)}</a>
          ${e.proveedor_activo ? "" : `<span class="pastilla pastilla--sin-punto pastilla--inactivo">Proveedor inactivo</span>`}
          <span class="ficha__dato-icono dato-mono" title="Dirección de red">${icono("red", "ic--sm")}${esc(e.direccion_red)}</span>
          ${e.gateway_red ? `<span class="dato-mono" title="Gateway">Gateway ${esc(e.gateway_red)}</span>` : ""}
          <span class="ficha__dato-icono" title="Edificio">${icono("edificio", "ic--sm")}${esc(e.edificio)}</span>
          <span class="dato-mono" title="Número interno del enlace">N.º ${esc(e.id)}</span>
        </div>
      </div>
      ${ctx.esAdmin ? `<div class="ficha__acciones">
        <button type="button" class="btn btn--secundario" data-eliminar>${icono("borrar")}Eliminar</button>
      </div>` : ""}
    </div>
    <div class="pestanas" role="tablist" aria-label="Información del enlace">
      ${pestanas.map((t) => `<button type="button" role="tab" id="tab-${t.clave}" aria-controls="panel-pestana" data-pestana="${t.clave}" aria-selected="${t.clave === actual}">${icono(t.icono)}${esc(t.titulo)}${t.clave === "archivos" ? `<span class="contador">${e.cantidad_archivos || 0}</span>` : ""}</button>`).join("")}
    </div>
    <div id="panel-pestana" role="tabpanel"></div>`;

  cont.querySelector("[data-eliminar]")?.addEventListener("click", async () => {
    const archivos = Number(e.cantidad_archivos) || 0;
    const ok = await confirmar({
      titulo: "Eliminar enlace",
      mensaje: `Se borrará el ${tituloEnlace(e).toLowerCase()} (${e.direccion_red}) de ${e.proveedor}${archivos ? ` y ${archivos === 1 ? "su archivo" : `sus ${archivos} archivos`} del servidor` : ""}. No se puede deshacer; la auditoría conserva sus datos.`,
      textoBoton: "Eliminar",
      accion: () => api(ruta(RECURSO, e.id), { metodo: "DELETE" }),
    });
    if (ok) { toast(`Se eliminó el ${tituloEnlace(e).toLowerCase()}.`); location.hash = "#/internet/enlaces"; }
  });

  const panel = cont.querySelector("#panel-pestana");
  async function mostrar(clave) {
    actual = clave;
    cont.querySelectorAll("[data-pestana]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.pestana === clave)));
    panel.setAttribute("aria-labelledby", `tab-${clave}`);
    history.replaceState(null, "", clave === "datos" ? base : `${base}/${clave}`);
    const caja = document.createElement("div");
    caja.innerHTML = cargandoHTML();
    panel.replaceChildren(caja);
    try {
      if (clave === "datos") await pestanaDatos(caja, e, ctx, recargar);
      else if (clave === "archivos") await pestanaArchivos(caja, e, ctx, recargar);
      else if (clave === "historial") await pestanaHistorial(caja, e);
    } catch (err) {
      if (!ctx.vigente()) return;
      caja.innerHTML = errorHTML(err instanceof ErrorApi ? err.message : "No se pudo mostrar esta sección.");
      if (!(err instanceof ErrorApi)) console.error(err);
    }
  }
  const tabs = cont.querySelector("[role=tablist]");
  tabs.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-pestana]");
    if (b && b.dataset.pestana !== actual) mostrar(b.dataset.pestana);
  });
  tabs.addEventListener("keydown", (ev) => {
    if (!["ArrowLeft", "ArrowRight"].includes(ev.key)) return;
    const botones = [...tabs.querySelectorAll("[data-pestana]")];
    const i = botones.findIndex((b) => b.dataset.pestana === actual);
    const sig = botones[(i + (ev.key === "ArrowRight" ? 1 : -1) + botones.length) % botones.length];
    sig.focus();
    mostrar(sig.dataset.pestana);
  });
  await mostrar(actual);
}

/* --------------------------------------------------------- Datos generales */
async function pestanaDatos(panel, e, ctx, recargar) {
  const info = revisarRed(e.direccion_red, e.mascara_red).info;
  const gps = coordenadas(e.gps_edificio);
  const dato = (titulo, valor, mono = false) => `<div><dt>${esc(titulo)}</dt><dd${mono ? ' class="dato-mono"' : ""}>${valor}</dd></div>`;
  const vacio = `<span class="secundario">—</span>`;

  panel.innerHTML = `
    <section class="panel">
      <div class="panel__cabeza">
        <div><h2>Datos del enlace</h2><p>Registrado ${esc(fecha(e.creado_en))}${e.actualizado_en && e.actualizado_en !== e.creado_en ? ` · modificado ${esc(fecha(e.actualizado_en))}` : ""}</p></div>
        ${ctx.esAdmin ? `<button type="button" class="btn btn--secundario btn--sm" data-editar>${icono("editar")}Editar</button>` : ""}
      </div>
      <div class="panel__cuerpo">
        <dl class="lista-datos">
          ${dato("Identificación interna", esc(e.id), true)}
          ${dato("Identificación del servicio", esc(e.id_servicio), true)}
          ${dato("Proveedor", `<a href="#/proveedores/${e.id_proveedor}">${esc(e.proveedor)}</a>${e.proveedor_activo ? "" : ` <span class="pastilla pastilla--sin-punto pastilla--inactivo">Inactivo</span>`}`)}
          ${dato("Identificación del suscriptor", e.id_suscriptor ? esc(e.id_suscriptor) : vacio, !!e.id_suscriptor)}
        </dl>
      </div>
    </section>
    <section class="panel">
      <div class="panel__cabeza"><div><h2>Red</h2><p>${esc(resumenRed(info))}</p></div></div>
      <div class="panel__cuerpo">
        <dl class="lista-datos">
          ${dato("Dirección de red", esc(e.direccion_red), true)}
          ${dato("Máscara", esc(e.mascara_red), true)}
          ${dato("Gateway", e.gateway_red ? esc(e.gateway_red) : vacio, !!e.gateway_red)}
          ${dato("Broadcast", e.broadcast_red ? esc(e.broadcast_red) : `<span class="secundario">${info?.prefijo > 30 ? "No tiene" : "—"}</span>`, !!e.broadcast_red)}
        </dl>
      </div>
    </section>
    <section class="panel">
      <div class="panel__cabeza"><div><h2>Ubicación</h2></div></div>
      <div class="panel__cuerpo">
        <dl class="lista-datos">
          ${dato("Edificio", `${esc(e.edificio)}${gps ? ` <a class="ficha__dato-icono" href="${esc(enlaceMaps(gps))}" target="_blank" rel="noopener">${icono("mapa", "ic--sm")}Ver en el mapa</a>` : ""}`)}
          ${dato("Ubicación en el edificio", e.ubicacion ? esc(e.ubicacion) : vacio)}
        </dl>
      </div>
    </section>`;

  panel.querySelector("[data-editar]")?.addEventListener("click", () => editarEnlace(panel, e, ctx, recargar));
}

async function editarEnlace(panel, e, ctx, recargar) {
  panel.innerHTML = cargandoHTML();
  const base = await datosBase(e.id_proveedor);
  if (!ctx.vigente()) return;
  panel.innerHTML = `
    <form class="panel" id="form-enlace" novalidate>
      <div class="panel__cabeza"><div><h2>Editar el enlace</h2><p>Los campos con * son obligatorios.</p></div></div>
      <div class="panel__cuerpo">
        <div data-error hidden style="margin-bottom:18px"></div>
        ${formularioHTML(base, e)}
      </div>
      <div class="panel__pie">
        <button type="button" class="btn btn--secundario" data-cancelar>Cancelar</button>
        <button class="btn btn--primario" type="submit">${icono("check")}Guardar cambios</button>
      </div>
    </form>`;
  const form = panel.querySelector("form");
  const caja = form.querySelector("[data-error]");
  enlazarCalculo(form);
  form.querySelector("[data-cancelar]").addEventListener("click", () => recargar("datos"));
  form.elements.namedItem("id_servicio").focus();
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    limpiarErrores(form);
    caja.hidden = true;
    let datos;
    try { datos = leerEnlace(form); } catch (err) { mostrarErrores(form, err, caja); return; }
    const boton = form.querySelector("[type=submit]");
    botonCargando(boton, true);
    try {
      await api(ruta(RECURSO, e.id), { metodo: "PUT", datos });
    } catch (err) {
      botonCargando(boton, false);
      if (!(err instanceof ErrorApi)) throw err;
      mostrarErrores(form, precisarError(err), caja);
      return;
    }
    toast("Se guardaron los cambios del enlace.");
    recargar("datos");
  });
}

/* ---------------------------------------------------------------- Archivos
   Los tres grupos de la especificación (configuración de red, infografías
   de red y notas) primero; los demás tipos del catálogo, en «Otros». */
const GRUPOS = [
  { clave: "configuracion", titulo: "Configuración de red", es: (d) => normalizar(d).startsWith("configuracion") },
  { clave: "infografia", titulo: "Infografías de red", es: (d) => normalizar(d).startsWith("infografia") },
  { clave: "nota", titulo: "Notas", es: (d) => normalizar(d).startsWith("nota") },
];
const grupoDe = (descripcion) => GRUPOS.find((g) => g.es(descripcion))?.clave || "otros";

function opcionesTipoHTML(tipos) {
  const orden = [...tipos].sort((a, b) => a.descripcion.localeCompare(b.descripcion, "es"));
  const op = (t) => `<option value="${t.id_doc}">${esc(t.descripcion)}</option>`;
  const principales = GRUPOS.flatMap((g) => orden.filter((t) => g.es(t.descripcion)));
  const otros = orden.filter((t) => grupoDe(t.descripcion) === "otros");
  return `<optgroup label="Del enlace">${principales.map(op).join("")}</optgroup>${otros.length ? `<optgroup label="Otros tipos">${otros.map(op).join("")}</optgroup>` : ""}`;
}

async function descargar(e, doc) {
  const blob = await api(ruta(RECURSO, e.id, "archivos", doc.num_linea, "archivo"), { comoArchivo: true });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = doc.nombre_archivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function verArchivo(e, doc) {
  abrirVistaPrevia({
    titulo: doc.tipo_documento,
    nombre: doc.nombre_archivo,
    obtener: () => api(ruta(RECURSO, e.id, "archivos", doc.num_linea, "vista-previa"), { comoArchivo: true }),
    alDescargar: () => descargar(e, doc).catch((err) => toast(err.message, "error")),
  });
}

async function pestanaArchivos(panel, e, ctx, recargar) {
  const admin = ctx.esAdmin;
  const [docs, tipos] = await Promise.all([api(ruta(RECURSO, e.id, "archivos")), filasCatalogo("tipos-documentos")]);

  const filaDoc = (doc) => `
    <li class="doc-red" data-num="${doc.num_linea}">
      ${doc.es_imagen && doc.imagen_url
        ? `<button type="button" class="doc-red__vista doc-red__vista--imagen" data-visor aria-label="Ver ${esc(doc.nombre_archivo)}"><img src="${esc(urlApi(doc.imagen_url))}" alt="" loading="lazy"></button>`
        : `<span class="doc-red__vista" aria-hidden="true">${icono("documento")}<span>${esc((doc.extension || "archivo").slice(0, 5).toUpperCase())}</span></span>`}
      <div class="doc-red__texto">
        <strong>${esc(doc.nombre_archivo)}</strong>
        <span class="secundario">${esc([grupoDe(doc.tipo_documento) === "otros" ? doc.tipo_documento : "", tamanoLegible(doc.tamano), `Subido ${fecha(doc.creado_en)}`].filter(Boolean).join(" · "))}</span>
      </div>
      <div class="doc-red__acciones">
        ${doc.tiene_vista_previa ? `<button type="button" class="btn btn--secundario btn--sm" data-ver>${icono("buscar")}Vista previa</button>` : ""}
        <button type="button" class="btn btn--secundario btn--sm" data-descargar>${icono("descargar")}Descargar</button>
        ${admin ? `
        <button type="button" class="btn-icono" data-editar aria-label="Cambiar tipo o reemplazar ${esc(doc.nombre_archivo)}" title="Cambiar tipo o reemplazar">${icono("editar")}</button>
        <button type="button" class="btn-icono btn-icono--peligro" data-borrar aria-label="Eliminar ${esc(doc.nombre_archivo)}" title="Eliminar">${icono("borrar")}</button>` : ""}
      </div>
    </li>`;

  const grupos = [...GRUPOS, { clave: "otros", titulo: "Otros archivos" }]
    .map((g) => ({ ...g, docs: docs.filter((d) => grupoDe(d.tipo_documento) === g.clave) }))
    .filter((g) => g.docs.length || g.clave !== "otros");

  panel.innerHTML = `
    ${admin ? `
    <section class="panel subida" data-zona-soltar>
      <div class="panel__cabeza"><div><h2>Agregar archivos</h2><p>Elija el tipo y uno o varios archivos, o arrástrelos aquí. Hasta ${MAX_MB_DOCUMENTO / 1024} GB por archivo.</p></div></div>
      <form class="panel__cuerpo" novalidate>
        <div data-error hidden style="margin-bottom:14px"></div>
        <div class="subida__campos">
          <div class="campo" data-campo="id_doc"><label for="sa-tipo">Tipo de archivo <span class="req" aria-hidden="true">*</span></label>
            <select id="sa-tipo" name="id_doc" required><option value="">Seleccione…</option>${opcionesTipoHTML(tipos)}</select><p class="error-campo" hidden></p></div>
          <div class="campo" data-campo="archivo"><label for="sa-archivo">Archivos <span class="req" aria-hidden="true">*</span></label>
            <input id="sa-archivo" name="archivo" type="file" class="control-archivo" multiple required><p class="error-campo" hidden></p></div>
          <button type="submit" class="btn btn--primario">${icono("subir")}Subir</button>
        </div>
        <div class="progreso" data-progreso hidden>
          <div class="progreso__barra"><span></span></div>
          <span class="progreso__texto" aria-live="polite"></span>
        </div>
      </form>
    </section>` : ""}
    ${grupos.map((g) => `
      <section class="panel" data-grupo="${g.clave}">
        <div class="panel__cabeza"><div><h2>${esc(g.titulo)}</h2><p>${g.docs.length ? `${g.docs.length} ${g.docs.length === 1 ? "archivo" : "archivos"}` : "Sin archivos"}</p></div></div>
        ${g.docs.length ? `<ul class="docs-red">${g.docs.map(filaDoc).join("")}</ul>` : ""}
      </section>`).join("")}`;

  const buscarDoc = (el) => docs.find((x) => String(x.num_linea) === el.closest("[data-num]")?.dataset.num);
  panel.addEventListener("click", async (ev) => {
    const doc = buscarDoc(ev.target);
    if (!doc) return;
    if (ev.target.closest("[data-visor]")) { abrirVisor(urlApi(doc.imagen_url), { titulo: doc.nombre_archivo, alt: doc.nombre_archivo }); return; }
    if (ev.target.closest("[data-ver]")) { verArchivo(e, doc); return; }
    const botonDescargar = ev.target.closest("[data-descargar]");
    if (botonDescargar) {
      botonCargando(botonDescargar, true);
      try { await descargar(e, doc); } catch (err) { toast(err.message, "error"); }
      botonCargando(botonDescargar, false);
      return;
    }
    if (ev.target.closest("[data-editar]")) {
      const r = await abrirFormulario({
        titulo: "Cambiar archivo",
        descripcion: doc.nombre_archivo,
        campos: [
          { nombre: "id_doc", etiqueta: "Tipo de archivo", tipo: "select", requerido: true, entero: true, opciones: opciones([...tipos].sort((a, b) => a.descripcion.localeCompare(b.descripcion, "es")), "id_doc") },
          { nombre: "archivo", etiqueta: "Reemplazar el archivo", tipo: "file", mayus: false, ayuda: "Opcional. Déjelo vacío para conservar el archivo actual." },
        ],
        valores: { id_doc: doc.id_doc },
        textoGuardar: "Guardar cambios",
        alGuardar: (datos, form) => {
          const archivo = form.elements.namedItem("archivo").files[0];
          if (archivo) {
            const problema = validarArchivo(archivo);
            if (problema) throw new ErrorApi(problema, 400, { archivo: problema });
          }
          const fd = new FormData();
          fd.append("id_doc", datos.id_doc);
          if (archivo) fd.append("archivo", archivo);
          return apiSubir(ruta(RECURSO, e.id, "archivos", doc.num_linea), fd, { metodo: "PATCH" });
        },
      });
      if (r) { toast("Se guardaron los cambios del archivo."); recargar("archivos"); }
      return;
    }
    if (ev.target.closest("[data-borrar]")) {
      const ok = await confirmar({
        titulo: "Eliminar archivo",
        mensaje: `Se borrará ${doc.nombre_archivo} (${doc.tipo_documento.toLowerCase()}) del enlace y del servidor.`,
        textoBoton: "Eliminar",
        accion: () => api(ruta(RECURSO, e.id, "archivos", doc.num_linea), { metodo: "DELETE" }),
      });
      if (ok) { toast(`Se eliminó ${doc.nombre_archivo}.`); recargar("archivos"); }
    }
  });

  if (!admin) return;

  /* ---- subir */
  const zona = panel.querySelector("[data-zona-soltar]");
  const form = zona.querySelector("form");
  const caja = form.querySelector("[data-error]");
  const input = form.elements.namedItem("archivo");
  const progreso = form.querySelector("[data-progreso]");
  const barra = progreso.querySelector(".progreso__barra span");
  const textoProgreso = progreso.querySelector(".progreso__texto");

  ["dragenter", "dragover"].forEach((t) => zona.addEventListener(t, (ev) => {
    if (![...(ev.dataTransfer?.types || [])].includes("Files")) return;
    ev.preventDefault();
    zona.classList.add("subida--encima");
  }));
  ["dragleave", "drop"].forEach((t) => zona.addEventListener(t, (ev) => {
    if (t === "dragleave" && zona.contains(ev.relatedTarget)) return;
    zona.classList.remove("subida--encima");
  }));
  zona.addEventListener("drop", (ev) => {
    if (!ev.dataTransfer?.files.length) return;
    ev.preventDefault();
    input.files = ev.dataTransfer.files;
    if (!form.id_doc.value) form.id_doc.focus();
  });

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    limpiarErrores(form);
    caja.hidden = true;
    if (!form.reportValidity()) return;
    const elegidos = [...input.files];
    const problemas = elegidos.map((a) => validarArchivo(a) && `${a.name}: ${validarArchivo(a)}`).filter(Boolean);
    if (problemas.length) {
      mostrarErrores(form, new ErrorApi("", 400, { archivo: problemas.join(" ") }), caja);
      return;
    }
    const boton = form.querySelector("[type=submit]");
    botonCargando(boton, true);
    progreso.hidden = false;
    const fallos = [];
    let subidos = 0;
    for (const [i, archivo] of elegidos.entries()) {
      const fd = new FormData();
      fd.append("id_doc", form.id_doc.value);
      fd.append("archivo", archivo);
      try {
        await apiSubir(ruta(RECURSO, e.id, "archivos"), fd, {
          alProgreso: (p) => {
            barra.style.width = `${Math.round(((i + p) / elegidos.length) * 100)}%`;
            textoProgreso.textContent = `${archivo.name}: ${Math.round(p * 100)} %${elegidos.length > 1 ? ` (archivo ${i + 1} de ${elegidos.length})` : ""}`;
          },
        });
        subidos += 1;
      } catch (err) {
        fallos.push(`${archivo.name}: ${err.message}`);
      }
    }
    if (subidos) toast(subidos === 1 ? "Se subió el archivo." : `Se subieron ${subidos} archivos.`);
    if (fallos.length && !subidos) {
      botonCargando(boton, false);
      progreso.hidden = true;
      mostrarErrores(form, new ErrorApi("", 400, { archivo: fallos.join(" ") }), caja);
      return;
    }
    if (fallos.length) toast(`No se pudieron subir: ${fallos.join(" ")}`, "error");
    recargar("archivos");
  });
}

/* --------------------------------------------------------------- Historial */
async function pestanaHistorial(panel, e) {
  panel.innerHTML = `
    <section class="panel">
      <div class="panel__cabeza"><div><h2>Historial</h2><p>Quién registró y modificó este enlace y sus archivos, y cuándo.</p></div></div>
      <div class="panel__cuerpo" data-feed-historial></div>
    </section>`;
  await feedAuditoria(panel.querySelector("[data-feed-historial]"), {}, {
    ruta: ruta(RECURSO, e.id, "historial"), limite: 20, vacio: "No hay cambios registrados para este enlace.",
  });
}
