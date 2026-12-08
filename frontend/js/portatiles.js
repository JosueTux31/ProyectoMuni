// Módulo de ubicación de portátiles: las portátiles envían su ubicación por
// SMS, el sistema lee los mensajes de la carpeta del módem y aquí se ven en
// el mapa (OpenStreetMap), en orden cronológico y por rango de fecha y hora.
// Cada punto se abre en Google Maps, y el recorrido se exporta para QGIS
// (GeoJSON), Google Earth o My Maps (KML) y Excel (CSV).
// El mapa del inicio está en vivo: se actualiza solo cada 30 segundos.
// Consultar: todos. Configurar la carpeta y leer con el botón: administradores.
import { api, ErrorApi } from "./api.js";
import {
  botonCargando, cargandoHTML, confirmar, errorHTML, esc, fecha, icono, limpiarErrores, mostrarErrores,
  tablaHTML, tiempoRelativo, toast, vacioHTML,
} from "./ui.js";
import { feedAuditoria } from "./auditoria.js";

const API = "portatiles";

/* =====================================================================
   Mapa: Leaflet con OpenStreetMap. Leaflet se carga primero de este mismo
   servidor (frontend/vendor, lo baja «python manage.py descargar_leaflet»)
   y, si no está, de unpkg.com. La integridad (SRI) asegura que en los dos
   casos es el archivo publicado de Leaflet 1.9.4.
   ===================================================================== */
const LEAFLET = {
  local: new URL("../vendor/leaflet-1.9.4/", import.meta.url).href,
  cdn: "https://unpkg.com/leaflet@1.9.4/dist/",
  cssSri: "sha512-Zcn6bjR/8RZbLEpLIeOwNtzREBAJnUKESxces60Mpoj+2okopSAcSUIUOseddDm0cxnGQzxIR7vJgsLZbdLE3w==",
  jsSri: "sha512-BwHfrr4c9kmRkLw6iXFdzcdWV/PGkVgiIyIWLLlTSXzWQzxuSg4DiQUCpauz/EWjgk5TYQqX/kvn9pG1NpYfqg==",
};
const TESELAS = "https://tile.openstreetmap.org";
const COLORES = ["#1E5C45", "#C2410C", "#1D4ED8", "#7C3AED", "#B91C1C", "#0F766E", "#A16207", "#BE185D"];
const COSTA_RICA = [9.93, -84.08];

/** Abre la conexión con el servidor de teselas mientras se carga lo demás. */
function preconectar(origen) {
  if (document.querySelector(`link[rel="preconnect"][href="${origen}"]`)) return;
  document.head.appendChild(Object.assign(document.createElement("link"), { rel: "preconnect", href: origen }));
}

function cargarScript(src, espera) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    Object.assign(s, { src, integrity: LEAFLET.jsSri, crossOrigin: "anonymous", async: true });
    const reloj = setTimeout(() => { s.remove(); reject(new Error("tiempo")); }, espera);
    s.onload = () => { clearTimeout(reloj); window.L?.map ? resolve(window.L) : reject(new Error("vacío")); };
    s.onerror = () => { clearTimeout(reloj); s.remove(); reject(new Error("no se pudo cargar")); };
    document.head.appendChild(s);
  });
}

function cargarCss() {
  if (document.querySelector("link[data-leaflet]")) return;
  const poner = (base, siFalla) => {
    const css = Object.assign(document.createElement("link"), {
      rel: "stylesheet", href: `${base}leaflet.css`, integrity: LEAFLET.cssSri, crossOrigin: "anonymous",
    });
    css.dataset.leaflet = "";
    if (siFalla) css.onerror = () => { css.remove(); siFalla(); };
    document.head.appendChild(css);
  };
  poner(LEAFLET.local, () => poner(LEAFLET.cdn));
}

let cargandoLeaflet = null;
/** Carga Leaflet una sola vez: del servidor y, si no está, de unpkg.com. */
function cargarLeaflet() {
  if (window.L?.map) return Promise.resolve(window.L);
  if (cargandoLeaflet) return cargandoLeaflet;
  preconectar(TESELAS);
  cargarCss();
  cargandoLeaflet = cargarScript(`${LEAFLET.local}leaflet.js`, 8000)
    .catch(() => cargarScript(`${LEAFLET.cdn}leaflet.js`, 15000))
    // Si falló, no se intenta otra vez en la misma página: sí después de 30 s
    .catch((e) => { setTimeout(() => { cargandoLeaflet = null; }, 30000); throw e; });
  return cargandoLeaflet;
}

/** Crea el mapa en `caja`. Devuelve null (y deja un aviso) si no se pudo cargar.
    muchos: true para dibujar cientos de puntos en canvas, que es más rápido. */
async function crearMapa(caja, { muchos = false } = {}) {
  caja.innerHTML = `<div class="mapa-portatiles" data-lienzo role="region" aria-label="Mapa de ubicaciones"></div>`;
  let L;
  try {
    L = await cargarLeaflet();
  } catch {
    caja.innerHTML = `<div class="aviso aviso--ocre aviso--mapa">${icono("alerta")}<span>No se pudo cargar el mapa: esta computadora no llega a internet (unpkg.com y openstreetmap.org). Las ubicaciones están en la lista, cada una con su enlace a Google Maps.</span></div>`;
    return null;
  }
  const lienzo = caja.querySelector("[data-lienzo]");
  if (!lienzo?.isConnected) return null;
  // Sin vista inicial: las teselas se piden recién cuando el mapa se ajusta a
  // los puntos, así no se bajan primero las de todo el país
  const mapa = L.map(lienzo, { zoomControl: true, preferCanvas: muchos });
  L.tileLayer(`${TESELAS}/{z}/{x}/{y}.png`, {
    maxZoom: 19,
    // OpenStreetMap bloquea las teselas que llegan sin Referer, y Django
    // manda «Referrer-Policy: same-origin» para todo el sitio: aquí, solo
    // para las teselas, se manda el origen (http://servidor:puerto/)
    referrerPolicy: "strict-origin-when-cross-origin",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  }).addTo(mapa);
  const capa = L.layerGroup().addTo(mapa);
  const marcadores = new Map();
  // Si la persona movió o acercó el mapa, el mapa en vivo no le cambia la vista
  let movido = false;
  for (const ev of ["pointerdown", "wheel", "keydown"]) lienzo.addEventListener(ev, () => { movido = true; }, { passive: true });
  let conVista = false;
  const ajustarA = (limites) => {
    if (limites.length === 1) mapa.setView(limites[0], 17);
    else if (limites.length) mapa.fitBounds(limites, { padding: [36, 36], maxZoom: 18 });
    else if (!conVista) mapa.setView(COSTA_RICA, 8);
    else return;
    conVista = true;
  };
  // Si nunca llegan puntos, se muestra Costa Rica
  setTimeout(() => { if (!conVista && lienzo.isConnected) ajustarA([]); }, 10000);
  return {
    /** series: [{ color, linea, puntos: [{ id, lat, lon, popup, etiqueta }] }] */
    dibujar(series) {
      capa.clearLayers();
      marcadores.clear();
      const limites = [];
      for (const s of series) {
        const coords = s.puntos.map((p) => [p.lat, p.lon]);
        if (s.linea && coords.length > 1) {
          L.polyline(coords, { color: s.color, weight: 3, opacity: 0.75 }).addTo(capa);
        }
        s.puntos.forEach((p, i) => {
          const primero = i === 0 && s.puntos.length > 1;
          const ultimo = i === s.puntos.length - 1;
          const m = L.circleMarker([p.lat, p.lon], {
            radius: ultimo ? 9 : primero ? 7 : 6,
            color: primero ? s.color : "#ffffff",
            weight: primero ? 3 : 2,
            fillColor: primero ? "#ffffff" : s.color,
            fillOpacity: 1,
          });
          m.bindPopup(p.popup).bindTooltip(p.etiqueta).addTo(capa);
          marcadores.set(p.id, m);
          limites.push([p.lat, p.lon]);
        });
      }
      ajustarA(limites);
      setTimeout(() => mapa.invalidateSize(), 50);
    },
    /** Un punto por id, actualizado en su lugar: el mapa en vivo no cierra el
        globo abierto. puntos: [{ id, lat, lon, color, popup, etiqueta }] */
    ponerPuntos(puntos, { ajustar = false, resaltar = [] } = {}) {
      const vistos = new Set();
      for (const p of puntos) {
        vistos.add(p.id);
        let m = marcadores.get(p.id);
        if (m) {
          m.setLatLng([p.lat, p.lon]);
          m.setStyle({ fillColor: p.color });
          m.setPopupContent(p.popup);
          m.setTooltipContent(p.etiqueta);
        } else {
          m = L.circleMarker([p.lat, p.lon], { radius: 9, color: "#ffffff", weight: 2, fillColor: p.color, fillOpacity: 1 })
            .bindPopup(p.popup).bindTooltip(p.etiqueta).addTo(capa);
          marcadores.set(p.id, m);
        }
        if (resaltar.includes(p.id)) {
          const el = m.getElement?.();
          if (el) {
            el.classList.remove("marcador-nuevo");
            void el.getBoundingClientRect();
            el.classList.add("marcador-nuevo");
          }
        }
      }
      for (const [id, m] of marcadores) {
        if (!vistos.has(id)) { capa.removeLayer(m); marcadores.delete(id); }
      }
      if (ajustar) ajustarA(puntos.map((p) => [p.lat, p.lon]));
      setTimeout(() => mapa.invalidateSize(), 50);
    },
    /** Vuelve a mostrar todos los puntos y deja que el mapa en vivo ajuste la vista. */
    verTodo() {
      movido = false;
      ajustarA([...marcadores.values()].map((m) => m.getLatLng()));
    },
    movido: () => movido,
    enfocar(id) {
      const m = marcadores.get(id);
      if (!m) return;
      mapa.setView(m.getLatLng(), Math.max(mapa.getZoom(), 17));
      m.openPopup();
      lienzo.scrollIntoView({ behavior: "smooth", block: "center" });
    },
  };
}

/* =====================================================================
   Utilidades
   ===================================================================== */
const conSegundos = new Intl.DateTimeFormat("es-CR", { dateStyle: "medium", timeStyle: "medium" });
const fechaHora = (v) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : conSegundos.format(d);
};
const relDias = new Intl.RelativeTimeFormat("es-CR", { numeric: "auto" });
/** «hace 5 minutos», «hoy a las 9:30 a. m.», «ayer», «hace 4 días» */
function hace(v) {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  if (Math.abs(Date.now() - d.getTime()) < 6 * 3600 * 1000) return tiempoRelativo(v);
  const hoy = new Date();
  const dias = Math.round((new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  if (dias === 0) return `hoy a las ${d.toLocaleTimeString("es-CR", { hour: "numeric", minute: "2-digit" })}`;
  return relDias.format(-dias, "day");
}
const plural = (n, uno, varios) => `${n ?? 0} ${Number(n) === 1 ? uno : varios}`;
const horaCorta = (v) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};
const telefono = (m) => {
  const n = String(m.num_celular || "");
  const local = n.length === 8 ? `${n.slice(0, 4)}-${n.slice(4)}` : n;
  return m.cod_pais ? `+${m.cod_pais} ${local}` : local;
};
const maps = (m) => `https://www.google.com/maps?q=${m.latitud},${m.longitud}`;
const osm = (m) => `https://www.openstreetmap.org/?mlat=${m.latitud}&mlon=${m.longitud}#map=18/${m.latitud}/${m.longitud}`;

/** Para <input type="datetime-local">: 2026-11-20T08:30 */
function aLocal(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function diaDe(valor) {
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return null;
  const desde = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0);
  const hasta = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59);
  return { desde: aLocal(desde), hasta: aLocal(hasta) };
}

/** Distancia aproximada en km entre puntos seguidos (fórmula del haversine). */
function distanciaKm(puntos) {
  const rad = (g) => (g * Math.PI) / 180;
  let total = 0;
  for (let i = 1; i < puntos.length; i += 1) {
    const [a, b] = [puntos[i - 1], puntos[i]];
    const dLat = rad(b.latitud - a.latitud);
    const dLon = rad(b.longitud - a.longitud);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitud)) * Math.cos(rad(b.latitud)) * Math.sin(dLon / 2) ** 2;
    total += 2 * 6371 * Math.asin(Math.sqrt(h));
  }
  return total;
}

function popupMensaje(m, orden) {
  const equipo = m.id_equipo
    ? `<a href="#/red/dispositivos/${m.id_equipo}">${esc(m.equipo || m.nombre_equipo || "Ver el equipo")}</a>`
    : "Sin registrar en equipos";
  return `
    <div class="popup-portatil">
      <strong>${esc(m.nom_equipo)}${orden ? ` · punto ${orden}` : ""}</strong>
      <span>Envío: ${esc(fechaHora(m.fecha_hora_envio))}</span>
      ${m.fecha_hora_recibido ? `<span>Recibido: ${esc(fechaHora(m.fecha_hora_recibido))}</span>` : ""}
      <span>Celular: ${esc(telefono(m))}</span>
      <span class="dato-mono">${esc(m.coordenadas_gps)}</span>
      ${m.mensaje ? `<span>«${esc(m.mensaje)}»</span>` : ""}
      <span>Equipo: ${equipo}</span>
      <span><a href="${esc(maps(m))}" target="_blank" rel="noopener">Abrir en Google Maps</a> · <a href="${esc(osm(m))}" target="_blank" rel="noopener">OpenStreetMap</a></span>
    </div>`;
}

async function descargarExportacion(boton, formato, query, nombre) {
  botonCargando(boton, true);
  try {
    const blob = await api(`${API}/mensajes/exportar/`, { query: { ...query, formato }, comoArchivo: true });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (e) {
    toast(e.message, "error");
  }
  botonCargando(boton, false);
}

function estadoLectura(conf) {
  if (!conf.ultima_lectura) return { clase: "aviso--ocre", texto: "Todavía no se ha leído la carpeta." };
  if (conf.ultima_lectura_error) return { clase: "aviso--error", texto: `La última lectura falló (${hace(conf.ultima_lectura)}): ${conf.ultima_lectura_error}` };
  return {
    clase: "aviso--info",
    texto: `Última lectura ${hace(conf.ultima_lectura)}: ${plural(conf.ultima_lectura_archivos, "archivo", "archivos")} en la carpeta, ${plural(conf.ultima_lectura_nuevos, "mensaje nuevo", "mensajes nuevos")}.`,
  };
}

async function leerAhora(boton) {
  botonCargando(boton, true);
  try {
    const r = await api(`${API}/leer/`, { metodo: "POST" });
    const partes = [`${r.nuevos} ${r.nuevos === 1 ? "mensaje nuevo" : "mensajes nuevos"}`];
    if (r.errores) partes.push(`${r.errores} ${r.errores === 1 ? "archivo no se pudo leer" : "archivos no se pudieron leer"}`);
    toast(`Se leyó la carpeta: ${partes.join(", ")}.`, r.errores ? "error" : undefined);
    return r;
  } catch (e) {
    toast(e.message, "error");
    return null;
  } finally {
    botonCargando(boton, false);
  }
}

/* =====================================================================
   Inicio del módulo: la última ubicación de cada portátil, en vivo
   ===================================================================== */
const EN_VIVO_SEGUNDOS = 30;
const horaDeHoy = (d) => d.toLocaleTimeString("es-CR", { hour: "numeric", minute: "2-digit", second: "2-digit" });
/** Lo que cambia cuando llega una ubicación nueva de una portátil */
const huellaPortatil = (p) => `${p.ultimo_mensaje}|${p.latitud}|${p.longitud}`;

export async function vistaInicioPortatiles(cont, _params, ctx) {
  ctx.migas([{ texto: "Inicio" }]);
  cont.innerHTML = cargandoHTML();
  cargarLeaflet().catch(() => {});
  const [conf, portatiles] = await Promise.all([api(`${API}/configuracion/`), api(`${API}/portatiles/`)]);
  if (!ctx.vigente()) return;

  cont.innerHTML = `
    <div class="saludo saludo--acciones">
      <div>
        <h1>Ubicación de portátiles</h1>
        <p>Las portátiles envían su ubicación por SMS. El sistema lee los mensajes de la carpeta del módem, los guarda en orden cronológico y los muestra en el mapa.</p>
      </div>
      ${ctx.esAdmin ? `<div class="encabezado__acciones">
        <a class="btn btn--secundario" href="#/portatiles/configuracion">${icono("sistema")}Configurar la lectura</a>
        <button type="button" class="btn btn--primario" data-leer>${icono("descargar")}Leer ahora</button>
      </div>` : ""}
    </div>
    ${ctx.esAdmin ? "" : `<div class="aviso aviso--ocre" style="margin-top:18px">${icono("candado")}<span>Su rol permite consultar las ubicaciones y exportarlas. La carpeta de los mensajes la configura un administrador.</span></div>`}
    <nav class="resumen" aria-label="Resumen de las ubicaciones" data-resumen-inicio></nav>
    <div data-estado></div>
    <section class="panel" style="margin-top:20px">
      <div class="panel__cabeza"><div><h2>Última ubicación de cada portátil</h2>
          <p>Haga clic en un punto para ver los datos del mensaje.</p>
          <p class="en-vivo" data-en-vivo role="status"></p></div>
        <div class="encabezado__acciones">
          <button type="button" class="btn btn--fantasma btn--sm" data-ver-todas hidden>${icono("mapa")}Ver todas</button>
          <a class="btn btn--fantasma btn--sm" href="#/portatiles/recorrido">${icono("mapa")}Ver recorridos</a>
        </div></div>
      <div data-mapa></div>
      <div data-lista></div>
    </section>
    ${ctx.esAdmin ? `
    <section class="panel" style="margin-top:20px">
      <div class="panel__cabeza"><div><h2>Actividad reciente</h2><p>Lecturas con el botón y cambios a la configuración.</p></div><a class="btn btn--fantasma btn--sm" href="#/portatiles/auditoria">Ver toda la auditoría</a></div>
      <div class="panel__cuerpo" data-actividad></div>
    </section>` : ""}`;

  const sigue = () => ctx.vigente() && cont.isConnected;
  const enVivo = cont.querySelector("[data-en-vivo]");
  const lista = cont.querySelector("[data-lista]");
  const cajaMapa = cont.querySelector("[data-mapa]");
  const verTodas = cont.querySelector("[data-ver-todas]");

  // Cada portátil conserva su color aunque lleguen otras
  const colores = new Map();
  const colorDe = (nombre) => {
    if (!colores.has(nombre)) colores.set(nombre, COLORES[colores.size % COLORES.length]);
    return colores.get(nombre);
  };
  let actuales = [];
  let huellas = new Map();
  let ultimaNovedad = null;
  let cargado = false;
  let mapa = null;
  let mapaPedido = false;

  function pintarResumen(c, ps) {
    cont.querySelector("[data-resumen-inicio]").innerHTML = `
      <a href="#/portatiles/recorrido"><b>${ps.length}</b><span>${ps.length === 1 ? "Portátil" : "Portátiles"}</span></a>
      <a href="#/portatiles/recorrido"><b>${c.cantidad_mensajes ?? 0}</b><span>${c.cantidad_mensajes === 1 ? "Mensaje con ubicación" : "Mensajes con ubicación"}</span></a>
      <a href="#/portatiles/recorrido"><b class="resumen__texto">${c.ultimo_mensaje ? esc(hace(c.ultimo_mensaje)) : "—"}</b><span>Último mensaje</span></a>
      <a href="${ctx.esAdmin ? "#/portatiles/configuracion" : "#/portatiles"}"><b>${c.cantidad_errores ?? 0}</b><span>${c.cantidad_errores === 1 ? "Archivo sin leer" : "Archivos sin leer"}</span></a>`;
    const estado = estadoLectura(c);
    cont.querySelector("[data-estado]").innerHTML = `<div class="aviso ${estado.clase}" style="margin-top:16px">${icono(estado.clase === "aviso--info" ? "reloj" : "alerta")}<span>${esc(estado.texto)} Carpeta: <span class="dato-mono">${esc(c.ruta)}</span>${c.lectura_automatica ? " · se lee sola cada minuto" : " · la lectura automática está apagada"}.</span></div>`;
  }

  function pintarLista(ps) {
    if (!ps.length) {
      lista.innerHTML = vacioHTML({
        icono: "mapa", titulo: "Todavía no hay ubicaciones",
        texto: "Cuando lleguen mensajes a la carpeta, aparecen aquí.",
      });
      return;
    }
    lista.innerHTML = tablaHTML({
      clicable: true,
      filas: ps,
      columnas: [
        { titulo: "Portátil", html: (p) => `<span class="muestra-color" style="--color:${colorDe(p.nom_equipo)}"></span><strong>${esc(p.nom_equipo)}</strong><span class="secundario">${esc(telefono(p))}</span>` },
        { titulo: "Equipo registrado", clase: "col-opcional", html: (p) => (p.id_equipo ? `<a href="#/red/dispositivos/${p.id_equipo}">${esc(p.equipo || p.nombre_equipo)}</a><span class="secundario">${esc([p.serie, p.placa_equipo].filter(Boolean).join(" · "))}</span>` : `<span class="secundario">Sin registrar</span>`) },
        { titulo: "Último mensaje", html: (p) => `${esc(fechaHora(p.ultimo_mensaje))}<span class="secundario">${esc(hace(p.ultimo_mensaje))}</span>` },
        { titulo: "Mensajes", clase: "col-numero col-opcional", html: (p) => String(p.cantidad) },
        { titulo: "", clase: "col-acciones", html: (p) => `<a class="btn btn--secundario btn--sm" href="#/portatiles/recorrido?nom_equipo=${encodeURIComponent(p.nom_equipo)}">${icono("mapa")}Recorrido</a>` },
      ],
    });
  }
  lista.addEventListener("click", (ev) => {
    if (ev.target.closest("a")) return;
    const tr = ev.target.closest("tr[data-i]");
    if (tr && actuales[Number(tr.dataset.i)]) {
      location.hash = `#/portatiles/recorrido?nom_equipo=${encodeURIComponent(actuales[Number(tr.dataset.i)].nom_equipo)}`;
    }
  });

  const puntosDe = (ps) => ps.map((p) => ({
    id: p.nom_equipo, lat: Number(p.latitud), lon: Number(p.longitud), color: colorDe(p.nom_equipo),
    etiqueta: `${p.nom_equipo} · ${fechaHora(p.ultimo_mensaje)}`,
    popup: popupMensaje({ ...p, fecha_hora_envio: p.ultimo_mensaje, fecha_hora_recibido: p.ultimo_recibido })
      + `<a class="popup-portatil__boton" href="#/portatiles/recorrido?nom_equipo=${encodeURIComponent(p.nom_equipo)}">Ver su recorrido</a>`,
  }));

  async function pintarMapa(ps, cambiadas, nuevas) {
    cajaMapa.hidden = !ps.length;
    if (!ps.length) return;
    if (!mapaPedido) {
      mapaPedido = true;
      mapa = await crearMapa(cajaMapa);
      if (!mapa || !sigue()) return;
      verTodas.hidden = false;
      mapa.ponerPuntos(puntosDe(actuales), { ajustar: true });
      return;
    }
    // Se ajusta la vista solo si llegó una portátil nueva y la persona no movió el mapa
    mapa?.ponerPuntos(puntosDe(ps), { ajustar: nuevas.length > 0 && !mapa.movido(), resaltar: cambiadas });
  }

  function pintarEnVivo(ok, detalle) {
    const ahora = horaDeHoy(new Date());
    enVivo.classList.toggle("en-vivo--falla", !ok);
    const novedad = ultimaNovedad ? ` · Última ubicación nueva: ${esc(ultimaNovedad.nombres)}, a las ${esc(ultimaNovedad.hora)}` : "";
    enVivo.innerHTML = ok
      ? `<span class="en-vivo__punto" aria-hidden="true"></span>En vivo: se actualiza solo cada ${EN_VIVO_SEGUNDOS} segundos · revisado a las ${esc(ahora)}${novedad}`
      : `<span class="en-vivo__punto" aria-hidden="true"></span>No se pudo actualizar a las ${esc(ahora)} (${esc(detalle)}); se intenta otra vez en ${EN_VIVO_SEGUNDOS} segundos${novedad}`;
  }

  function pintar(c, ps) {
    const cambiadas = ps.filter((p) => huellas.has(p.nom_equipo) && huellas.get(p.nom_equipo) !== huellaPortatil(p)).map((p) => p.nom_equipo);
    const nuevas = ps.filter((p) => !huellas.has(p.nom_equipo)).map((p) => p.nom_equipo);
    const primeraVez = !cargado;
    cargado = true;
    if (!primeraVez && (cambiadas.length || nuevas.length)) {
      ultimaNovedad = { nombres: [...nuevas, ...cambiadas].join(", "), hora: horaDeHoy(new Date()) };
    }
    actuales = ps;
    huellas = new Map(ps.map((p) => [p.nom_equipo, huellaPortatil(p)]));
    ps.forEach((p) => colorDe(p.nom_equipo));
    pintarResumen(c, ps);
    pintarLista(ps);
    return pintarMapa(ps, [...cambiadas, ...nuevas], primeraVez ? [] : nuevas);
  }

  // Actualización en vivo: mientras la página esté abierta y la pestaña a la vista
  let temporizador = null;
  let enCurso = false;
  const programar = () => {
    clearTimeout(temporizador);
    if (sigue() && !document.hidden) temporizador = setTimeout(actualizar, EN_VIVO_SEGUNDOS * 1000);
  };
  async function actualizar() {
    if (!sigue() || enCurso) return;
    enCurso = true;
    try {
      const [c, ps] = await Promise.all([api(`${API}/configuracion/`), api(`${API}/portatiles/`)]);
      if (!sigue()) return;
      await pintar(c, ps);
      pintarEnVivo(true);
    } catch (e) {
      if (sigue()) pintarEnVivo(false, e instanceof ErrorApi ? e.message : "sin conexión con el servidor");
    } finally {
      enCurso = false;
      programar();
    }
  }
  document.addEventListener("visibilitychange", function alVolver() {
    if (!sigue()) { clearTimeout(temporizador); document.removeEventListener("visibilitychange", alVolver); return; }
    // Con la pestaña oculta no se pregunta nada; al volver se actualiza de una vez
    if (document.hidden) clearTimeout(temporizador);
    else actualizar();
  });

  verTodas.addEventListener("click", () => mapa?.verTodo());
  const actividad = cont.querySelector("[data-actividad]");
  const pintarActividad = () => feedAuditoria(actividad, { tabla: "smss" }, { limite: 6, paginar: false, vacio: "Todavía no hay lecturas con el botón." })
    .catch((e) => { actividad.innerHTML = errorHTML(e.message); });
  if (actividad) pintarActividad();
  cont.querySelector("[data-leer]")?.addEventListener("click", async (ev) => {
    const r = await leerAhora(ev.currentTarget);
    if (r && sigue()) {
      clearTimeout(temporizador);
      await actualizar();
      if (actividad) pintarActividad();
    }
  });

  await pintar(conf, portatiles);
  if (!sigue()) return;
  pintarEnVivo(true);
  programar();
}

/* =====================================================================
   Recorridos: los puntos de una o varias portátiles en un rango
   ===================================================================== */
export async function vistaRecorrido(cont, _params, ctx) {
  ctx.migas([{ texto: "Recorridos" }]);
  const q = ctx.query || new URLSearchParams();
  cont.innerHTML = cargandoHTML();
  cargarLeaflet().catch(() => {});
  const portatiles = await api(`${API}/portatiles/`);
  if (!ctx.vigente()) return;

  cont.innerHTML = `
    <div class="encabezado">
      <div>
        <h1>Recorridos</h1>
        <p>Las ubicaciones de cada portátil en orden cronológico, por la fecha y hora en que la portátil envió el mensaje.</p>
      </div>
    </div>
    <section class="panel">
      <form class="filtros filtros--recorrido" id="filtros-recorrido" novalidate>
        <div class="campo campo--ancho"><label for="rc-portatil">Portátil</label>
          <select id="rc-portatil" name="nom_equipo"><option value="">Todas las portátiles</option>
            ${portatiles.map((p) => `<option value="${esc(p.nom_equipo)}">${esc(p.nom_equipo)} (${p.cantidad})</option>`).join("")}
          </select></div>
        <div class="campo" data-campo="desde"><label for="rc-desde">Desde</label><input id="rc-desde" name="desde" type="datetime-local" step="60"><p class="error-campo" hidden></p></div>
        <div class="campo" data-campo="hasta"><label for="rc-hasta">Hasta</label><input id="rc-hasta" name="hasta" type="datetime-local" step="60"><p class="error-campo" hidden></p></div>
        <div class="filtros__botones">
          <button type="submit" class="btn btn--primario">${icono("mapa")}Ver en el mapa</button>
        </div>
        <div class="rangos" role="group" aria-label="Rangos rápidos">
          <button type="button" class="chip" data-rango="dia">Día del último mensaje</button>
          <button type="button" class="chip" data-rango="24">Últimas 24 horas</button>
          <button type="button" class="chip" data-rango="7">Últimos 7 días</button>
          <button type="button" class="chip" data-rango="todo">Todo</button>
        </div>
      </form>
      <div data-error hidden class="panel__cuerpo"></div>
      <div class="recorrido-resumen" data-resumen aria-live="polite"></div>
      <div data-mapa></div>
      <div class="exportar" data-exportar hidden>
        <span>Exportar estas ubicaciones:</span>
        <button type="button" class="btn btn--secundario btn--sm" data-formato="geojson" title="Para QGIS: Capa › Añadir capa › Añadir capa vectorial">${icono("descargar")}GeoJSON (QGIS)</button>
        <button type="button" class="btn btn--secundario btn--sm" data-formato="kml" title="Para Google Earth, Google My Maps o QGIS">${icono("descargar")}KML (Google Earth y My Maps)</button>
        <button type="button" class="btn btn--secundario btn--sm" data-formato="csv" title="Para Excel, o QGIS como texto delimitado">${icono("descargar")}CSV</button>
        <a class="btn btn--fantasma btn--sm" data-ruta-maps target="_blank" rel="noopener" hidden>${icono("externo")}Recorrido en Google Maps</a>
      </div>
    </section>
    <section class="panel" style="margin-top:20px">
      <div class="panel__cabeza"><div><h2>Ubicaciones</h2><p>En orden cronológico. «Ver» lleva al punto en el mapa.</p></div></div>
      <div data-lista>${cargandoHTML()}</div>
    </section>`;

  const form = cont.querySelector("#filtros-recorrido");
  const cajaError = cont.querySelector("[data-error]");
  const resumen = cont.querySelector("[data-resumen]");
  const lista = cont.querySelector("[data-lista]");
  const barraExportar = cont.querySelector("[data-exportar]");
  const rutaMaps = cont.querySelector("[data-ruta-maps]");
  const colores = new Map(portatiles.map((p, i) => [p.nom_equipo, COLORES[i % COLORES.length]]));
  let filas = [];
  let consulta = {};
  let mapa = null;
  const mapaListo = crearMapa(cont.querySelector("[data-mapa]"), { muchos: true }).then((m) => { mapa = m; return m; });

  const ultimoDe = (nombre) => {
    if (nombre) return portatiles.find((p) => p.nom_equipo === nombre)?.ultimo_mensaje;
    return portatiles.map((p) => p.ultimo_mensaje).sort().pop();
  };
  function ponerRango(tipo) {
    const ultimo = ultimoDe(form.nom_equipo.value);
    if (tipo === "todo") { form.desde.value = ""; form.hasta.value = ""; return; }
    if (tipo === "dia") {
      const r = ultimo ? diaDe(ultimo) : null;
      form.desde.value = r?.desde || "";
      form.hasta.value = r?.hasta || "";
      return;
    }
    const ahora = new Date();
    const horas = tipo === "24" ? 24 : 24 * 7;
    form.desde.value = aLocal(new Date(ahora.getTime() - horas * 3600 * 1000));
    form.hasta.value = aLocal(ahora);
  }

  if (q.has("nom_equipo")) form.nom_equipo.value = q.get("nom_equipo");
  if (q.has("desde") || q.has("hasta")) {
    form.desde.value = (q.get("desde") || "").slice(0, 16);
    form.hasta.value = (q.get("hasta") || "").slice(0, 16);
  } else {
    ponerRango("dia");
  }

  async function cargar() {
    limpiarErrores(form);
    cajaError.hidden = true;
    consulta = Object.fromEntries(["nom_equipo", "desde", "hasta"].map((n) => [n, form[n].value.trim()]));
    const qs = new URLSearchParams(Object.entries(consulta).filter(([, v]) => v)).toString();
    history.replaceState(null, "", `#/portatiles/recorrido${qs ? `?${qs}` : ""}`);
    lista.innerHTML = cargandoHTML();
    try {
      filas = await api(`${API}/mensajes/`, { query: consulta });
    } catch (e) {
      if (!(e instanceof ErrorApi)) throw e;
      filas = [];
      lista.innerHTML = "";
      resumen.textContent = "";
      mostrarErrores(form, e, cajaError);
      mapaListo.then((m) => m?.dibujar([]));
      return;
    }
    if (!ctx.vigente()) return;
    pintar();
  }

  function pintar() {
    const grupos = new Map();
    for (const m of filas) {
      if (!grupos.has(m.nom_equipo)) grupos.set(m.nom_equipo, []);
      grupos.get(m.nom_equipo).push(m);
    }
    barraExportar.hidden = !filas.length;
    if (!filas.length) {
      resumen.textContent = "";
      lista.innerHTML = vacioHTML({
        icono: "mapa", titulo: "No hay ubicaciones en ese rango",
        texto: "Pruebe con otro rango de fecha y hora, o con «Día del último mensaje».",
      });
      mapaListo.then((m) => m?.dibujar([]));
      rutaMaps.hidden = true;
      return;
    }
    const km = [...grupos.values()].reduce((s, g) => s + distanciaKm(g), 0);
    const primero = filas[0].fecha_hora_envio;
    const ultimo = filas[filas.length - 1].fecha_hora_envio;
    resumen.innerHTML = `${icono("punto")}<span><strong>${filas.length}</strong> ${filas.length === 1 ? "ubicación" : "ubicaciones"} de <strong>${grupos.size}</strong> ${grupos.size === 1 ? "portátil" : "portátiles"}, de ${esc(fechaHora(primero))} a ${esc(fechaHora(ultimo))} · unos ${km.toLocaleString("es-CR", { maximumFractionDigits: 1 })} km recorridos.</span>
      <span class="leyenda">${[...grupos.keys()].map((n) => `<span><span class="muestra-color" style="--color:${colores.get(n) || COLORES[0]}"></span>${esc(n)}</span>`).join("")}
        <span><span class="muestra-color muestra-color--inicio"></span>primer punto</span><span><span class="muestra-color muestra-color--grande"></span>último</span></span>`;

    // Recorrido de una sola portátil en Google Maps (hasta 25 puntos)
    const una = grupos.size === 1 ? [...grupos.values()][0] : null;
    rutaMaps.hidden = !(una && una.length >= 2 && una.length <= 25);
    if (!rutaMaps.hidden) rutaMaps.href = `https://www.google.com/maps/dir/${una.map((m) => `${m.latitud},${m.longitud}`).join("/")}`;

    const orden = new Map();
    for (const g of grupos.values()) g.forEach((m, i) => orden.set(m.id, i + 1));
    lista.innerHTML = tablaHTML({
      filas,
      columnas: [
        { titulo: "#", clase: "col-numero", html: (m) => String(orden.get(m.id)) },
        { titulo: "Portátil", html: (m) => `<span class="muestra-color" style="--color:${colores.get(m.nom_equipo) || COLORES[0]}"></span><strong>${esc(m.nom_equipo)}</strong><span class="secundario">${esc(telefono(m))}</span>` },
        { titulo: "Envío", html: (m) => `${esc(fechaHora(m.fecha_hora_envio))}${m.fecha_hora_recibido ? `<span class="secundario">Recibido ${esc(horaCorta(m.fecha_hora_recibido))}</span>` : ""}` },
        { titulo: "Coordenadas GPS", clase: "col-opcional", html: (m) => `<span class="dato-mono">${esc(m.coordenadas_gps)}</span>${m.mensaje ? `<span class="secundario">«${esc(m.mensaje)}»</span>` : ""}` },
        { titulo: "Equipo", clase: "col-opcional", html: (m) => (m.id_equipo ? `<a href="#/red/dispositivos/${m.id_equipo}">${esc(m.nombre_equipo || m.equipo)}</a>` : `<span class="secundario">Sin registrar</span>`) },
        {
          titulo: "", clase: "col-acciones",
          html: (m) => `<button type="button" class="btn btn--secundario btn--sm" data-ver="${m.id}">${icono("mapa")}Ver</button>
            <a class="btn-icono" href="${esc(maps(m))}" target="_blank" rel="noopener" title="Abrir en Google Maps" aria-label="Abrir en Google Maps">${icono("externo")}</a>`,
        },
      ],
    });

    mapaListo.then((m) => {
      if (!m || !ctx.vigente()) return;
      m.dibujar([...grupos.entries()].map(([nombre, puntos]) => ({
        color: colores.get(nombre) || COLORES[0],
        linea: true,
        puntos: puntos.map((p, i) => ({
          id: p.id, lat: Number(p.latitud), lon: Number(p.longitud),
          etiqueta: `${nombre} · ${i + 1} · ${horaCorta(p.fecha_hora_envio)}`,
          popup: () => popupMensaje(p, i + 1),
        })),
      })));
    });
  }

  lista.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-ver]");
    if (!b) return;
    if (mapa) mapa.enfocar(Number(b.dataset.ver));
    else window.open(maps(filas.find((m) => m.id === Number(b.dataset.ver))), "_blank", "noopener");
  });
  form.addEventListener("submit", (ev) => { ev.preventDefault(); cargar(); });
  form.nom_equipo.addEventListener("change", () => { ponerRango("dia"); cargar(); });
  form.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-rango]");
    if (!b) return;
    ponerRango(b.dataset.rango);
    cargar();
  });
  barraExportar.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-formato]");
    if (!b) return;
    const sello = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    const base = (consulta.nom_equipo || "portatiles").toLowerCase().replace(/\s+/g, "_");
    descargarExportacion(b, b.dataset.formato, consulta, `ubicaciones_${base}_${sello}.${b.dataset.formato}`);
  });

  await cargar();
}

/* =====================================================================
   Configuración de la lectura (administradores)
   ===================================================================== */
export async function vistaConfiguracionPortatiles(cont, _params, ctx) {
  ctx.migas([{ texto: "Lectura de mensajes" }]);
  cont.innerHTML = cargandoHTML();
  const [conf, errores] = await Promise.all([api(`${API}/configuracion/`), api(`${API}/errores/`)]);
  if (!ctx.vigente()) return;
  const estado = estadoLectura(conf);

  cont.innerHTML = `
    <div class="encabezado">
      <div>
        <h1>Lectura de mensajes</h1>
        <p>La carpeta donde el módem deja los mensajes SMS recibidos. El sistema solo la lee: no mueve ni borra los archivos.</p>
      </div>
      <div class="encabezado__acciones"><button type="button" class="btn btn--primario" data-leer>${icono("descargar")}Leer ahora</button></div>
    </div>
    <div class="aviso ${estado.clase}" data-estado>${icono(estado.clase === "aviso--info" ? "reloj" : "alerta")}<span>${esc(estado.texto)}</span></div>
    <form class="panel" id="form-lectura" novalidate style="margin-top:20px">
      <div class="panel__cabeza"><div><h2>Carpeta de los mensajes</h2><p>Normalmente <span class="dato-mono">/var/spool/sms/incoming</span>.</p></div></div>
      <div class="panel__cuerpo">
        <div data-error hidden style="margin-bottom:14px"></div>
        <div class="campo" data-campo="ruta">
          <label for="lc-ruta">Ruta de la carpeta <span class="req" aria-hidden="true">*</span></label>
          <input id="lc-ruta" name="ruta" type="text" class="dato-mono" maxlength="255" required value="${esc(conf.ruta)}" spellcheck="false" autocomplete="off">
          <p class="ayuda">Si los mensajes llegan a otro servidor (por ejemplo LD12-SRV-02), esa carpeta se monta en este servidor (NFS o sshfs) y aquí va la ruta donde quedó montada. El usuario con que corre el sistema debe poder leerla.</p>
          <p class="error-campo" hidden></p>
        </div>
        <label class="casilla"><input type="checkbox" name="lectura_automatica"${conf.lectura_automatica ? " checked" : ""}><span>Leer los mensajes nuevos solos, cada minuto</span></label>
        <div data-prueba aria-live="polite"></div>
      </div>
      <div class="panel__pie">
        <button type="button" class="btn btn--secundario" data-probar>${icono("buscar")}Probar la carpeta</button>
        <button type="submit" class="btn btn--primario">${icono("check")}Guardar</button>
      </div>
    </form>
    <section class="panel" style="margin-top:20px">
      <div class="panel__cabeza"><div><h2>Archivos que no se pudieron leer</h2><p>No se vuelven a intentar solos. Si se corrige el archivo, «Volver a leer» lo intenta otra vez.</p></div>
        ${errores.length ? `<button type="button" class="btn btn--secundario btn--sm" data-reintentar-todos>${icono("cambiar")}Volver a leer todos</button>` : ""}</div>
      <div data-errores></div>
    </section>
    <section class="panel" style="margin-top:20px">
      <div class="panel__cabeza"><div><h2>Formato de los mensajes</h2></div></div>
      <div class="panel__cuerpo texto-ayuda">
        <p>Cada archivo trae un encabezado y, después de una línea vacía, el mensaje. Del encabezado se toman <span class="dato-mono">From</span> (el número con su código de país), <span class="dato-mono">Sent</span> (envío), <span class="dato-mono">Received</span> (recibido) e <span class="dato-mono">IMEI</span>. Del mensaje, el nombre de la portátil es la línea antes de las coordenadas, y lo que viene después de las coordenadas se guarda como texto del mensaje.</p>
        <pre class="ejemplo-sms">From: 50688200103
Sent: 26-11-22 09:00:00
Received: 26-11-22 09:00:07
IMEI: 350000000000001

Ts
LAP-TI-02
10.0741820, -84.3109640
Saliendo hacia el plantel</pre>
        <p>La portátil se vincula sola con su equipo en Equipos municipales: por el número de su línea o por su nombre en la red.</p>
      </div>
    </section>`;

  const form = cont.querySelector("#form-lectura");
  const caja = form.querySelector("[data-error]");
  const prueba = form.querySelector("[data-prueba]");
  const recargar = () => vistaConfiguracionPortatiles(cont, _params, ctx);

  const pintarPrueba = (r) => {
    prueba.innerHTML = `<div class="aviso ${r.ok ? "aviso--info" : "aviso--error"}" style="margin-top:14px">${icono(r.ok ? "check" : "alerta")}<span>${esc(r.detail)}${r.ok && r.ultimo_archivo ? ` El más nuevo es <span class="dato-mono">${esc(r.ultimo_archivo)}</span>, del ${esc(fechaHora(r.ultima_fecha))}.` : ""}</span></div>`;
  };
  form.querySelector("[data-probar]").addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    botonCargando(b, true);
    try { pintarPrueba(await api(`${API}/configuracion/probar/`, { query: { ruta: form.ruta.value.trim() } })); } catch (e) { toast(e.message, "error"); }
    botonCargando(b, false);
  });
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    limpiarErrores(form);
    caja.hidden = true;
    const boton = form.querySelector("[type=submit]");
    botonCargando(boton, true);
    try {
      const r = await api(`${API}/configuracion/`, { metodo: "PUT", datos: { ruta: form.ruta.value.trim(), lectura_automatica: form.lectura_automatica.checked } });
      toast("Se guardó la configuración de la lectura.");
      pintarPrueba(r.prueba);
      form.ruta.value = r.ruta;
    } catch (e) {
      if (!(e instanceof ErrorApi)) throw e;
      if (/ruta/i.test(e.message) && !Object.keys(e.campos || {}).length) e.campos = { ruta: e.message };
      mostrarErrores(form, e, caja);
    }
    botonCargando(boton, false);
  });
  cont.querySelector("[data-leer]").addEventListener("click", async (ev) => {
    const r = await leerAhora(ev.currentTarget);
    if (r && ctx.vigente()) recargar();
  });

  const cajaErrores = cont.querySelector("[data-errores]");
  if (!errores.length) {
    cajaErrores.innerHTML = vacioHTML({ icono: "check", titulo: "Todos los archivos se pudieron leer" });
  } else {
    cajaErrores.innerHTML = tablaHTML({
      filas: errores,
      columnas: [
        { titulo: "Archivo", html: (f) => `<span class="dato-mono">${esc(f.archivo)}</span><span class="secundario">${esc(fecha(f.fecha_archivo))}</span>` },
        { titulo: "Motivo", html: (f) => esc(f.motivo) },
        { titulo: "", clase: "col-acciones", html: (f) => `<button type="button" class="btn btn--secundario btn--sm" data-reintentar="${esc(f.archivo)}">${icono("cambiar")}Volver a leer</button>` },
      ],
    });
  }
  async function reintentar(boton, archivo) {
    const ok = archivo ? true : await confirmar({
      titulo: "Volver a leer todos", mensaje: `Se intentarán leer otra vez los ${errores.length} archivos de la lista.`, textoBoton: "Volver a leer",
    });
    if (!ok) return;
    botonCargando(boton, true);
    try {
      await api(archivo ? `${API}/errores/${encodeURIComponent(archivo)}/` : `${API}/errores/`, { metodo: "DELETE" });
    } catch (e) {
      toast(e.message, "error");
      botonCargando(boton, false);
      return;
    }
    await leerAhora(boton);
    if (ctx.vigente()) recargar();
  }
  cont.addEventListener("click", (ev) => {
    const uno = ev.target.closest("[data-reintentar]");
    if (uno) reintentar(uno, uno.dataset.reintentar);
    const todos = ev.target.closest("[data-reintentar-todos]");
    if (todos) reintentar(todos, null);
  });
}
