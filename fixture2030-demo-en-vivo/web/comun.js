/* Demo en vivo del Fixture 2030 (Grupo 7): lo comun a la pagina.
 * Utilidades para armar la pantalla, las llamadas a servidor.py, la barra de arriba (salud de las bases,
 * enlaces, tamano de letra) y la sesion de admin (vive en Redis, por la API).
 * Nada de innerHTML con datos: todo pasa por textContent. */
"use strict";

function h(tag, attrs, ...hijos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const hijo of hijos.flat(Infinity)) {
    if (hijo === null || hijo === undefined || hijo === false) continue;
    el.append(hijo instanceof Node ? hijo : document.createTextNode(String(hijo)));
  }
  return el;
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtMs = (ms) => (ms === null || ms === undefined ? "–" : `${Number(ms).toFixed(ms < 10 ? 1 : 0)} ms`);
const miles = (n) => Number(n || 0).toLocaleString("es-AR");
const minutoTexto = (m) => (m > 90 ? `90+${m - 90}'` : `${m}'`);
const ICONO = { Gol: "⚽", Amarilla: "🟨", Roja: "🟥", Sustitucion: "🔁" };
const paisDe = (usuarioId) => (usuarioId || "").split("-")[1]?.toUpperCase() || "";

const BASES = {
  mongodb: { nombre: "MongoDB", color: "var(--mongodb)" },
  neo4j: { nombre: "Neo4j", color: "var(--neo4j)" },
  cassandra: { nombre: "Cassandra", color: "var(--cassandra)" },
  redis: { nombre: "Redis", color: "var(--redis)" },
  influxdb: { nombre: "InfluxDB", color: "var(--influxdb)" },
  iris: { nombre: "IRIS", color: "var(--iris)" },
};
const etiquetaBase = (b) => h("span", { class: "etiqueta-base", style: `background:${BASES[b].color}` }, BASES[b].nombre);

// Para que sirve cada endpoint de la API del Hito 10 (una linea).
const PARA_QUE = {
  "GET /equipos": "Lista las selecciones, con filtro por confederación y paginado.",
  "GET /equipos/{codigo}": "Ficha de una selección por su código FIFA (ranking, confederación, plantel).",
  "GET /equipos/{codigo}/jugadores": "Plantel de una selección, con filtro por posición.",
  "GET /jugadores/{codigo}": "Ficha de un jugador con sus estadísticas acumuladas.",
  "GET /partidos/{codigo}": "El partido con sus dos equipos y la sede, en una consulta de grafo.",
  "GET /partidos/{codigo}/eventos": "Goles, tarjetas y cambios del partido con quién los protagonizó.",
  "GET /partidos/{codigo}/entidad-compleja": "El objeto Partido completo: estado, árbitro y eventos.",
  "GET /partidos/{codigo}/comentarios": "Últimos comentarios de un bloque de 5 minutos (exige el bloque).",
  "GET /sesiones/{usuario_id}": "Sesión de un usuario y cuánto le queda antes de vencer.",
  "GET /partidos/{codigo}/cache": "Marcador en vivo guardado en caché (vence a los 60 s).",
  "GET /partidos/{codigo}/estadisticas": "Puntos crudos de un equipo en una ventana de tiempo.",
  "GET /partidos/{codigo}/estadisticas/agregacion": "Un valor resumido de la ventana: AVG de la posesión, MAX de pases o tiros.",
  "GET /partidos/{codigo}/estadisticas/por-minuto": "La serie del partido resumida por minuto (date_bin), para el gráfico.",
  "GET /partidos/{codigo}/audiencia": "Pico y promedio de usuarios conectados por región.",
  "POST /partidos/{codigo}/comentarios": "Publica un comentario; la misma clave de idempotencia no lo duplica.",
  "PATCH /partidos/{codigo}/estado": "Avanza el estado del partido (Pendiente → EnJuego → Finalizado); lo ilegal da 409.",
  "DELETE /partidos/{codigo}/cache": "Invalida la caché del partido (repetirlo no es error).",
  "PUT /carga/partidos/{codigo}": "Da de alta el partido en el grafo: equipos, sede y relaciones.",
  "PUT /carga/partidos/{codigo}/convocados": "Carga los jugadores convocados y los une a su selección.",
  "PUT /carga/partidos/{codigo}/eventos/{evento_codigo}": "Registra un gol, tarjeta o cambio unido al partido y al jugador.",
  "DELETE /carga/partidos/{codigo}": "Borra el partido y sus eventos del grafo.",
  "PUT /carga/partidos/{codigo}/entidad-compleja": "Crea el objeto Partido en Pendiente, con su árbitro.",
  "POST /carga/partidos/{codigo}/entidad-compleja/eventos": "Agrega un evento al objeto; si el partido terminó, 409.",
  "DELETE /carga/partidos/{codigo}/entidad-compleja": "Borra el objeto Partido y sus eventos.",
  "POST /carga/partidos/{codigo}/estadisticas": "Escribe estadísticas de los equipos, de a un segundo.",
  "POST /carga/partidos/{codigo}/audiencia": "Escribe usuarios conectados por región, de a un segundo.",
  "POST /carga/jugadores/estadisticas": "Suma (o resta) goles, tarjetas y partidos jugados a cada jugador.",
  "PUT /carga/partidos/{codigo}/cache": "Guarda el marcador en vivo en la caché.",
  "PUT /carga/sesiones/{usuario_id}": "Crea una sesión (la del admin), con el token guardado hasheado.",
  "POST /carga/sesiones/{usuario_id}/verificar": "Comprueba el token de una sesión y la renueva.",
  "POST /carga/sesiones/{usuario_id}/actividad": "Registra actividad de un usuario y renueva sus 30 minutos.",
  "DELETE /carga/sesiones/{usuario_id}": "Cierra una sesión.",
  "POST /carga/sesiones/actividad": "Crea o renueva miles de sesiones de hinchas en un pipeline.",
  "POST /carga/sesiones/borrar": "Cierra muchas sesiones de una vez.",
  "POST /carga/partidos/{codigo}/comentarios/lote": "Escribe hasta 2.000 comentarios de un pico en una partición.",
  "DELETE /carga/partidos/{codigo}/comentarios": "Borra una partición de comentarios (partido y bloque).",
  "DELETE /carga/usuarios/{usuario_id}/comentarios": "Borra la vista por usuario de un usuario.",
  "POST /carga/usuarios/comentarios/borrar": "Borra la vista por usuario de miles de usuarios.",
  "GET /salud": "Estado y milisegundos de cada base (con ?forzar=true no usa lo guardado).",
  "GET /salud/vivo": "¿Responde el proceso de la API? No toca ninguna base.",
  "GET /salud/listo": "¿Puede atender? up, degraded o down (503 si no hay ninguna base).",
  "GET /metrics": "Métricas en formato Prometheus (lo raspa cada 15 s).",
};

// --- Llamadas a servidor.py --------------------------------------------------------

async function pedir(ruta, metodo = "GET", cuerpo) {
  const opciones = { method: metodo, headers: {} };
  if (cuerpo !== undefined) {
    opciones.body = JSON.stringify(cuerpo);
    opciones.headers["Content-Type"] = "application/json";
  }
  try {
    const r = await fetch(ruta, opciones);
    let json = null;
    try { json = await r.json(); } catch { /* sin cuerpo */ }
    return { status: r.status, json };
  } catch {
    return { status: 0, json: { mensaje: "No responde servidor.py" } };
  }
}

// GET a la API: servidor.py devuelve 200 y el status real en X-Demo-Status (un 404 esperado, como un
// partido sin cargar o la cache vencida, no ensucia la consola del navegador).
async function leer(ruta) {
  let resp;
  try {
    resp = await fetch("/api" + ruta, { headers: { "X-Demo-Envolver": "1" } });
  } catch {
    return { status: 0, json: null };
  }
  let json = null;
  try { json = JSON.parse(await resp.text()); } catch { json = null; }
  return { status: Number(resp.headers.get("X-Demo-Status")) || resp.status, json };
}

let CONFIG = { grafana: "http://localhost:3001", prometheus: "http://localhost:9090" };
const configLista = fetch("/control/config").then((r) => r.json()).then((c) => { CONFIG = c; }).catch(() => {});
async function promql(consulta) {
  const r = await fetch("/prom/api/v1/query?query=" + encodeURIComponent(consulta));
  const j = await r.json();
  if (j.status !== "success") throw new Error(j.error || "Prometheus no respondió");
  return j.data.result;
}

// Repite fn cada ms mientras el nodo siga en pantalla.
function mientrasVisible(nodo, fn, ms) {
  const vuelta = async () => {
    if (!document.body.contains(nodo)) return;
    try { await fn(); } catch (e) { console.warn(e); }
    setTimeout(vuelta, ms);
  };
  setTimeout(vuelta, 0);
}

// --- Sesion de admin (necesaria para simular) ------------------------------------------

let ADMIN = null; // {usuario, segundos_restantes} mientras haya sesion
const SIM_INFO = { disponible: true, configurado: true, usuario: "admin", detalle: null };
let relojAdmin = null;
let alCambiarAdmin = () => {};

async function actualizarAdmin() {
  const antes = Boolean(ADMIN);
  const r = await pedir("/control/admin/yo");
  SIM_INFO.disponible = r.status === 200;
  SIM_INFO.detalle = r.json?.detalle || r.json?.mensaje || null;
  ADMIN = r.status === 200 ? r.json.admin : null;
  if (r.status === 200) { SIM_INFO.configurado = r.json.configurado; SIM_INFO.usuario = r.json.usuario; }
  pintarAdmin();
  if (antes !== Boolean(ADMIN)) alCambiarAdmin();
}
function pintarAdmin() {
  const zona = document.querySelector("#zona-admin");
  clearInterval(relojAdmin);
  if (!ADMIN) {
    zona.replaceChildren(h("button", { class: "boton-chico", onclick: abrirLogin, disabled: !SIM_INFO.disponible,
      title: SIM_INFO.disponible ? "Habilita el simulador" : "Simulador no disponible: " + SIM_INFO.detalle }, "Entrar como admin"));
    return;
  }
  let resto = ADMIN.segundos_restantes || 0;
  const reloj = h("span", { class: "mono" });
  const tic = () => { reloj.textContent = `${String(Math.floor(resto / 60)).padStart(2, "0")}:${String(resto % 60).padStart(2, "0")}`; resto = Math.max(0, resto - 1); };
  tic();
  relojAdmin = setInterval(tic, 1000);
  zona.replaceChildren(
    h("span", { class: "chip-admin", title: "Sesión guardada en Redis: vence a los 30 minutos y cada acción la renueva." }, h("i"), "admin · ", reloj),
    h("button", { class: "boton-chico", onclick: salirAdmin }, "Salir"));
}
function abrirLogin() {
  const error = h("p", { class: "error-login" }, SIM_INFO.configurado ? "" : "Falta DEMO_ADMIN_CLAVE en fixture2030-demo-en-vivo/.env.");
  const usuario = h("input", { name: "usuario", value: SIM_INFO.usuario, autocomplete: "username", required: true });
  const clave = h("input", { name: "clave", type: "password", autocomplete: "current-password", required: true });
  const entrar = h("button", { class: "boton", type: "submit" }, "Entrar");
  const dlg = h("dialog", { class: "dialogo" });
  dlg.append(h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      entrar.disabled = true;
      const r = await pedir("/control/admin/entrar", "POST", { usuario: usuario.value, clave: clave.value });
      entrar.disabled = false;
      if (r.json?.ok) { dlg.close(); await actualizarAdmin(); return; }
      error.textContent = r.json?.mensaje || "No se pudo entrar.";
      clave.select();
    },
  },
  h("h3", {}, "Entrar como admin"),
  h("p", { class: "explica" }, "Habilita el simulador de partidos. La sesión se guarda en Redis y vence a los 30 minutos."),
  h("label", {}, "Usuario", usuario), h("label", {}, "Clave", clave), error,
  h("div", { class: "acciones" }, entrar, h("button", { class: "boton secundario", type: "button", onclick: () => dlg.close() }, "Cancelar"))));
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  (usuario.value ? clave : usuario).focus();
}
async function salirAdmin() {
  await pedir("/control/admin/salir", "POST");
  await actualizarAdmin();
}

// --- Barra de arriba: salud de las bases (cada 5 s), enlaces y tamano de letra -----------------

(function barra() {
  const orden = ["mongodb", "neo4j", "cassandra", "redis", "influxdb", "iris"];
  const salud = document.querySelector("#salud");
  const pildoras = { api: salud.querySelector('[data-base="api"]') };
  for (const b of orden) { pildoras[b] = h("span", { class: "pildora", "data-base": b }, h("i"), BASES[b].nombre); salud.append(pildoras[b]); }
  async function revisar() {
    const r = await leer("/salud?forzar=true");
    pildoras.api.dataset.estado = r.status === 200 ? "up" : "down";
    for (const b of orden) {
      const d = r.json?.dependencias?.[b];
      pildoras[b].dataset.estado = d ? d.estado : "";
      pildoras[b].title = d ? `${BASES[b].nombre}: ${d.estado} (${fmtMs(d.ms)})` : "sin datos (¿la API está levantada?)";
    }
  }
  revisar();
  setInterval(revisar, 5000);

  let tam = Number(localStorage.getItem("tam-letra")) || 16;
  const aplicar = () => { document.documentElement.style.fontSize = tam + "px"; localStorage.setItem("tam-letra", tam); };
  document.querySelector("#letra-mas").onclick = () => { tam = Math.min(24, tam + 1); aplicar(); };
  document.querySelector("#letra-menos").onclick = () => { tam = Math.max(12, tam - 1); aplicar(); };
  aplicar();

  configLista.then(() => {
    document.querySelector("#enlace-grafana").href = `${CONFIG.grafana}/d/fixture2030/fixture2030?orgId=1&refresh=10s`;
    document.querySelector("#enlace-prometheus").href = `${CONFIG.prometheus}/targets`;
  });
})();
