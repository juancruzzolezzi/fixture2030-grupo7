/* Demo en vivo del Fixture 2030 (Grupo 7).
 * Cada flujo es una lista de pasos. Un paso es una request real a la API del Hito 10
 * (pasa por servidor.py en /api) o una accion fija sobre Docker (/control/accion).
 * Cada paso dice que status espera: asi la demo muestra los casos buenos y tambien
 * los errores que la API tiene que dar (400, 404, 409, 422, 503).
 * No se usa innerHTML con datos de la API: todo pasa por textContent. */
"use strict";

// --- Utilidades -------------------------------------------------------------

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
const SVG = "http://www.w3.org/2000/svg";
function s(tag, attrs, ...hijos) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) el.setAttribute(k, v);
  for (const hijo of hijos.flat()) if (hijo !== null && hijo !== undefined) el.append(hijo instanceof Node ? hijo : document.createTextNode(String(hijo)));
  return el;
}
const hora = () => new Date().toLocaleTimeString("es-AR", { hour12: false });
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtMs = (ms) => (ms === null || ms === undefined ? "–" : `${Number(ms).toFixed(ms < 10 ? 1 : 0)} ms`);

const BASES = {
  mongodb: { nombre: "MongoDB", color: "var(--mongodb)" },
  neo4j: { nombre: "Neo4j", color: "var(--neo4j)" },
  cassandra: { nombre: "Cassandra", color: "var(--cassandra)" },
  redis: { nombre: "Redis", color: "var(--redis)" },
  influxdb: { nombre: "InfluxDB", color: "var(--influxdb)" },
  iris: { nombre: "IRIS", color: "var(--iris)" },
  api: { nombre: "API", color: "var(--api)" },
  monitoreo: { nombre: "Prometheus + Grafana", color: "var(--monitoreo)" },
};
const etiquetaBase = (b) => h("span", { class: "etiqueta-base", style: `background:${BASES[b].color}` }, BASES[b].nombre);

const PARTIDO = "F2030-006";
const BLOQUE = "203006181800";
const BLOQUE_DEMO = "203006181810"; // el mismo que usa servidor.py para "mirar adentro"
const VENTANA = "desde=2030-06-18T18:00:00Z&hasta=2030-06-18T18:05:00Z";

async function llamar(metodo, ruta, cuerpo) {
  const inicio = performance.now();
  const opciones = { method: metodo, headers: {} };
  if (cuerpo !== undefined) {
    opciones.body = JSON.stringify(cuerpo);
    opciones.headers["Content-Type"] = "application/json";
  }
  let resp;
  try {
    resp = await fetch("/api" + ruta, opciones);
  } catch (e) {
    return { status: 0, ms: null, json: { error: { tipo: "sin_servidor", mensaje: "No responde servidor.py" } } };
  }
  const texto = await resp.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { json = texto; }
  const ms = parseFloat(resp.headers.get("X-Demo-Ms"));
  return { status: resp.status, ms: isNaN(ms) ? performance.now() - inicio : ms, requestId: resp.headers.get("X-Request-Id"), json, metodo, ruta };
}
async function control(accion) {
  const r = await fetch("/control/accion/" + accion, { method: "POST" });
  return r.json();
}
async function nativo(clave) {
  const r = await fetch("/control/nativo/" + clave);
  return r.json();
}

// --- Resultados (para el menu y la matriz de "correr todo") ----------------

const RESULTADOS = {}; // RESULTADOS[seccion][indicePaso] = {ok, status}
function registrar(seccion, i, ok, status) {
  (RESULTADOS[seccion] ||= {})[i] = { ok, status };
  pintarMenu();
}

// --- Representaciones de respuestas -----------------------------------------

function errorApi(r) {
  const j = r.json || {};
  if (j.error) {
    return h("div", { class: "error-api" }, h("b", {}, j.error.tipo), " · ", j.error.mensaje,
      j.error.request_id ? h("div", { class: "mono", style: "font-size:.75rem;color:var(--suave);margin-top:.2rem" }, "request_id " + j.error.request_id) : null);
  }
  if (j.detail) { // validacion de FastAPI (422)
    const d = Array.isArray(j.detail) ? j.detail : [j.detail];
    return h("div", { class: "error-api" }, h("b", {}, "422 · validacion de FastAPI"), " · ",
      d.map((x) => `${(x.loc || []).join(".")}: ${x.msg || x}`).join("; "));
  }
  return h("div", { class: "error-api" }, typeof j === "string" ? j : JSON.stringify(j));
}

function tabla(columnas, filas) {
  return h("table", { class: "datos" },
    h("thead", {}, h("tr", {}, columnas.map((c) => h("th", { class: c.num ? "num" : null }, c.t)))),
    h("tbody", {}, filas.map((f) => h("tr", {}, columnas.map((c) => h("td", { class: c.num ? "num" : null }, c.v(f)))))));
}
function ficha(pares) {
  return h("div", { class: "ficha" }, pares.filter(Boolean).map(([k, v]) => h("div", {}, h("span", {}, k), h("b", {}, v ?? "–"))));
}
function terminal(texto) { return h("pre", { class: "consulta terminal" }, texto); }

// Grafo chico en SVG para los resultados de Neo4j (posiciones fijas, no hace falta un motor de layout).
const COLOR_NODO = { Partido: "#0F1A4A", Equipo: "#2B6CD9", Sede: "#4A5578", Evento: "#B8660B", Jugador: "#0B8793" };
function grafo(nodos, aristas, ancho, alto) {
  const porId = Object.fromEntries(nodos.map((n) => [n.id, n]));
  const W = 132, H = 46;
  const svg = s("svg", { class: "grafo", viewBox: `0 0 ${ancho} ${alto}`, role: "img", "aria-label": "Grafo devuelto por Neo4j" });
  svg.append(s("defs", {}, s("marker", { id: "flecha", viewBox: "0 0 10 10", refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" },
    s("path", { d: "M0,0 L10,5 L0,10 z", fill: "#4A5578" }))));
  for (const a of aristas) {
    const o = porId[a.de], d = porId[a.a];
    // recorta la linea en el borde de cada caja
    const dx = d.x - o.x, dy = d.y - o.y;
    const t = (n) => Math.min((W / 2 + 4) / Math.abs(dx || 1e-9), (H / 2 + 4) / Math.abs(dy || 1e-9), 0.5);
    const x1 = o.x + dx * t(o), y1 = o.y + dy * t(o), x2 = d.x - dx * t(d), y2 = d.y - dy * t(d);
    svg.append(s("line", { x1, y1, x2, y2, stroke: "#4A5578", "stroke-width": 1.6, "marker-end": "url(#flecha)" }));
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const ancho = a.etiqueta.length * 6.4 + 10;
    svg.append(s("rect", { x: mx - ancho / 2, y: my - 9, width: ancho, height: 18, rx: 4, fill: "#F3F6FC" }));
    svg.append(s("text", { x: mx, y: my + 4, "text-anchor": "middle", "font-size": 10.5, fill: "#4A5578", "font-family": "Consolas, monospace" }, a.etiqueta));
  }
  for (const n of nodos) {
    const c = COLOR_NODO[n.tipo] || "#4A5578";
    svg.append(s("rect", { x: n.x - W / 2, y: n.y - H / 2, width: W, height: H, rx: 8, fill: "#fff", stroke: c, "stroke-width": 2 }));
    svg.append(s("text", { x: n.x, y: n.y - 6, "text-anchor": "middle", "font-size": 10, fill: c, "font-weight": 600 }, ":" + n.tipo));
    svg.append(s("text", { x: n.x, y: n.y + 11, "text-anchor": "middle", "font-size": 12.5, fill: "#0B1437", "font-weight": 600 }, n.etiqueta));
  }
  return svg;
}
function grafoPartido(p) {
  return grafo([
    { id: "a", tipo: "Equipo", etiqueta: `${p.equipo_a} · ${p.equipo_a_nombre}`, x: 90, y: 60 },
    { id: "p", tipo: "Partido", etiqueta: p.codigo, x: 330, y: 60 },
    { id: "b", tipo: "Equipo", etiqueta: `${p.equipo_b} · ${p.equipo_b_nombre}`, x: 570, y: 60 },
    { id: "s", tipo: "Sede", etiqueta: p.sede || "(sin sede)", x: 330, y: 175 },
  ], [
    { de: "a", a: "p", etiqueta: "DISPUTA {A}" }, { de: "b", a: "p", etiqueta: "DISPUTA {B}" },
    { de: "p", a: "s", etiqueta: "SE_JUEGA_EN" },
  ], 660, 210);
}
function grafoEventos(codigo, eventos) {
  const alto = Math.max(110, eventos.length * 70 + 40);
  const nodos = [{ id: "p", tipo: "Partido", etiqueta: codigo, x: 85, y: alto / 2 }];
  const aristas = [];
  eventos.forEach((e, i) => {
    const y = 55 + i * 70;
    nodos.push({ id: "e" + i, tipo: "Evento", etiqueta: `${e.tipo} ${e.minuto}'`, x: 330, y });
    nodos.push({ id: "j" + i, tipo: "Jugador", etiqueta: `${e.jugador_codigo} ${e.jugador_apellido}`, x: 575, y });
    aristas.push({ de: "e" + i, a: "p", etiqueta: "OCURRE_EN" }, { de: "j" + i, a: "e" + i, etiqueta: "PROTAGONIZA" });
  });
  return grafo(nodos, aristas, 660, alto);
}

// Grafico de linea de la posesion (InfluxDB). Dos series como maximo, leyenda + etiqueta al final + tooltip.
function graficoPosesion(series) {
  const caja = h("div", { class: "grafico" });
  const W = 640, H = 230, m = { i: 46, d: 70, a: 14, b: 32 };
  const todos = series.flatMap((x) => x.puntos);
  if (!todos.length) return h("p", { class: "explica" }, "La ventana no tiene puntos.");
  const t0 = Date.parse("2030-06-18T18:00:00Z");
  const minuto = (p) => (Date.parse(p.time.endsWith("Z") ? p.time : p.time + "Z") - t0) / 60000;
  const vals = todos.map((p) => p.posesion_pct);
  const yMin = Math.floor((Math.min(...vals) - 3) / 5) * 5, yMax = Math.ceil((Math.max(...vals) + 3) / 5) * 5;
  const xMax = Math.max(4, ...todos.map(minuto));
  const X = (v) => m.i + (v / xMax) * (W - m.i - m.d), Y = (v) => H - m.b - ((v - yMin) / (yMax - yMin)) * (H - m.a - m.b);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Posesion por minuto" });
  for (let v = yMin; v <= yMax; v += 5) {
    svg.append(s("line", { x1: m.i, x2: W - m.d, y1: Y(v), y2: Y(v), stroke: "#E3E8F2" }));
    svg.append(s("text", { x: m.i - 8, y: Y(v) + 4, "text-anchor": "end", "font-size": 11, fill: "#4A5578" }, v + "%"));
  }
  for (let v = 0; v <= xMax; v++) svg.append(s("text", { x: X(v), y: H - 10, "text-anchor": "middle", "font-size": 11, fill: "#4A5578" }, `18:0${v}`));
  const tip = h("div", { class: "tooltip" });
  series.forEach((serie) => {
    const pts = serie.puntos.map((p) => [X(minuto(p)), Y(p.posesion_pct), p]);
    if (pts.length > 1) svg.append(s("path", { d: "M" + pts.map((q) => q[0].toFixed(1) + "," + q[1].toFixed(1)).join(" L"), fill: "none", stroke: serie.color, "stroke-width": 2, "stroke-linejoin": "round" }));
    pts.forEach(([x, y, p]) => {
      svg.append(s("circle", { cx: x, cy: y, r: 4.5, fill: serie.color, stroke: "#fff", "stroke-width": 2 }));
      const zona = s("circle", { cx: x, cy: y, r: 14, fill: "transparent", style: "cursor:default" });
      zona.addEventListener("mouseenter", () => {
        tip.textContent = "";
        tip.append(h("b", {}, serie.nombre), ` · ${p.time.slice(11, 16)}`, h("br"), `posesión ${p.posesion_pct}%`, h("br"), `pases ${p.pases_completados} · tiros ${p.tiros}`);
        tip.style.display = "block";
        tip.style.left = `${(x / W) * 100}%`; tip.style.top = `${(y / H) * 100 - 30}%`;
      });
      zona.addEventListener("mouseleave", () => (tip.style.display = "none"));
      svg.append(zona);
    });
    const [ux, uy] = pts[pts.length - 1];
    svg.append(s("text", { x: ux + 10, y: uy + 4, "font-size": 12, fill: "#0B1437", "font-weight": 600 }, `${serie.nombre} ${serie.puntos[serie.puntos.length - 1].posesion_pct}%`));
  });
  caja.append(h("div", { class: "leyenda" }, series.map((x) => h("span", {}, h("i", { style: `background:${x.color}` }), x.nombre))), svg, tip);
  return caja;
}
function tablaPuntos(series) {
  return tabla([
    { t: "Equipo", v: (p) => p.equipo_id }, { t: "Hora", v: (p) => p.time.slice(11, 19) },
    { t: "Posesión %", num: true, v: (p) => p.posesion_pct }, { t: "Pases (acum.)", num: true, v: (p) => p.pases_completados },
    { t: "Tiros (acum.)", num: true, v: (p) => p.tiros },
  ], series.flatMap((x) => x.puntos));
}

function feedComentarios(items, resaltar) {
  if (!items.length) return h("p", { class: "explica" }, "No hay comentarios en este bloque.");
  return h("div", {}, items.map((c) => h("div", { class: "comentario", style: resaltar && c.comentario_id === resaltar ? "background:#FFF7DD" : null },
    h("span", { class: "quien" }, c.usuario_nombre), h("span", { class: "cuando" }, String(c.creado_en).replace("T", " ").slice(0, 19)),
    c.estado !== "visible" ? h("span", { class: "estado-pendiente" }, `(${c.estado})`) : null,
    h("div", {}, c.contenido))));
}

// Cuenta regresiva del TTL de Redis: se actualiza sola cada segundo.
function ttlVivo(segundos) {
  const el = h("span", { class: "ttl", "data-vence": String(Date.now() + segundos * 1000) });
  actualizarTtl(el);
  return el;
}
function actualizarTtl(el) {
  const resto = Math.round((Number(el.dataset.vence) - Date.now()) / 1000);
  if (resto <= 0) { el.textContent = "vencida"; el.classList.add("vencida"); return; }
  el.textContent = `${String(Math.floor(resto / 60)).padStart(2, "0")}:${String(resto % 60).padStart(2, "0")}`;
}
setInterval(() => document.querySelectorAll(".ttl[data-vence]").forEach(actualizarTtl), 1000);

// --- Monitoreo (Hito 13): Prometheus por /prom (solo lectura) y paneles de Grafana embebidos ---

let CONFIG = { grafana: "http://localhost:3001", prometheus: "http://localhost:9090" };
const configLista = fetch("/control/config").then((r) => r.json()).then((c) => { CONFIG = c; }).catch(() => {});

async function promGet(ruta) {
  const r = await fetch("/prom" + ruta);
  const j = await r.json();
  if (j.status !== "success") throw new Error(j.error || "Prometheus no respondió");
  return j.data;
}
const promql = async (q) => (await promGet("/api/v1/query?query=" + encodeURIComponent(q))).result;
async function promHay() { try { await promGet("/api/v1/query?query=up"); return true; } catch { return false; } }
async function estadoRegla(nombre, database) {
  const data = await promGet("/api/v1/rules?type=alert");
  for (const g of data.groups) for (const regla of g.rules) {
    if (regla.name !== nombre) continue;
    const a = regla.alerts.find((x) => !database || x.labels.database === database);
    return a ? a.state : "inactive";
  }
  return "inactive";
}
// Espera hasta que `prueba()` devuelva true, consultando cada `cada` ms.
async function esperarA(prueba, maxMs, cada = 2000) {
  const inicio = Date.now();
  while (Date.now() - inicio < maxMs) {
    try { if (await prueba()) return Date.now() - inicio; } catch { /* Prometheus puede tardar en contestar */ }
    await esperar(cada);
  }
  return null;
}
const segDesde = (t0) => (t0 ? `${((Date.now() - t0) / 1000).toFixed(0)} s despues de detener Redis` : "");
const SIN_MONITOREO = { ok: true, omitido: true, salida: "El monitoreo del Hito 13 no está levantado: se saltea (ver sección 8)." };

function panelGrafana(id, titulo, alto = 240) {
  const src = `${CONFIG.grafana}/d-solo/fixture2030/fixture2030?orgId=1&panelId=${id}&from=now-10m&to=now&refresh=10s&theme=light`;
  return h("iframe", { src, title: titulo, style: `width:100%;height:${alto}px;border:1px solid var(--linea);border-radius:8px;background:#fff` });
}
const ESTADO_REGLA = { inactive: ["inactiva", "var(--suave)"], pending: ["pendiente (esperando el for:)", "#B8660B"], firing: ["DISPARADA", "var(--mal)"] };
const chipRegla = (estado) => h("b", { style: `color:${(ESTADO_REGLA[estado] || ESTADO_REGLA.inactive)[1]}` }, (ESTADO_REGLA[estado] || [estado])[0]);

// Trafico desde el navegador para que los graficos se muevan (las mismas lecturas de la demo).
const RUTAS_TRAFICO = ["/equipos/ARG", "/equipos?confederacion=UEFA", "/jugadores/ARG-10", `/partidos/${PARTIDO}`, `/partidos/${PARTIDO}/eventos`,
  `/partidos/${PARTIDO}/comentarios?bloque_horario=${BLOQUE}&limite=10`, "/sesiones/user-00001", `/partidos/${PARTIDO}/estadisticas?equipo_id=ARG&${VENTANA}`,
  `/partidos/${PARTIDO}/entidad-compleja`];
async function generarTrafico(segundos, alProgresar) {
  await control("redis/sembrar"); // la sesion vence a los 30 min: sin esto, esas lecturas dan 404
  const fin = Date.now() + segundos * 1000;
  const cuenta = { total: 0, "2xx": 0, "4xx": 0, "5xx": 0 };
  const trabajador = async () => {
    while (Date.now() < fin) {
      const r = await llamar("GET", RUTAS_TRAFICO[Math.floor(Math.random() * RUTAS_TRAFICO.length)]);
      cuenta.total++;
      cuenta[r.status >= 500 || r.status === 0 ? "5xx" : r.status >= 400 ? "4xx" : "2xx"]++;
      alProgresar(cuenta, Math.max(0, fin - Date.now()));
      await esperar(60);
    }
  };
  await Promise.all([1, 2, 3, 4].map(trabajador));
  return cuenta;
}

// Lo que se limpia al cambiar de seccion (sondeos periodicos).
let limpiezas = [];
function cadaTanto(fn, ms) { fn(); const id = setInterval(fn, ms); limpiezas.push(() => clearInterval(id)); }

// Tarjeta "Prometheus mirando a Redis", para la falla controlada.
function vigiaRedis(ctx) {
  const cuerpo = h("div", {}, h("p", { class: "explica" }, "Consultando Prometheus…"));
  const bitacora = h("ul", { class: "linea-tiempo" });
  let anterior = null;
  cadaTanto(async () => {
    if (!(await promHay())) { cuerpo.replaceChildren(h("p", { class: "explica" }, "Prometheus no responde: levantar el monitoreo (sección 8).")); return; }
    const [api, exp, alerta] = await Promise.all([
      promql('database_up{database="redis"}'), promql("redis_up"), estadoRegla("BaseDeDatosCaida", "redis"),
    ]).catch(() => [[], [], "?"]);
    const v = (res) => (res[0] ? res[0].value[1] : "sin dato");
    const ahora = `${v(api)}|${v(exp)}|${alerta}`;
    cuerpo.replaceChildren(h("table", { class: "datos" }, h("tbody", {},
      h("tr", {}, h("td", {}, h("code", {}, 'database_up{database="redis"}'), h("div", { class: "explica", style: "margin:0" }, "chequeo de la API, raspado cada 15 s")), h("td", { class: "num" }, h("b", {}, v(api) === "1" ? "1 · arriba" : v(api) === "0" ? "0 · CAÍDA" : v(api)))),
      h("tr", {}, h("td", {}, h("code", {}, "redis_up"), h("div", { class: "explica", style: "margin:0" }, "redis-exporter, mirando el motor directo")), h("td", { class: "num" }, h("b", {}, v(exp) === "1" ? "1 · arriba" : v(exp) === "0" ? "0 · CAÍDA" : v(exp)))),
      h("tr", {}, h("td", {}, "Alerta ", h("code", {}, "BaseDeDatosCaida"), h("div", { class: "explica", style: "margin:0" }, "database_up == 0 durante 1 min")), h("td", { class: "num" }, chipRegla(alerta))))));
    if (anterior !== null && ahora !== anterior) {
      bitacora.prepend(h("li", {}, h("span", { class: "hora" }, hora()), h("span", {}, `database_up=${v(api)} · redis_up=${v(exp)} · alerta ${(ESTADO_REGLA[alerta] || [alerta])[0]}`, ctx.t0 ? h("span", { class: "explica" }, ` (${segDesde(ctx.t0)})`) : null)));
    }
    anterior = ahora;
  }, 3000);
  return h("div", { class: "tarjeta" }, h("h3", {}, "Lo que ve Prometheus de Redis ", etiquetaBase("monitoreo")), cuerpo,
    h("p", { class: "explica", style: "margin:.6rem 0 .2rem" }, "Cambios, en vivo:"), bitacora);
}

// --- Definicion de los flujos ----------------------------------------------

const FLUJOS = {
  mongodb: {
    base: "mongodb", titulo: "Equipos y jugadores", menu: "Equipos y jugadores",
    bajada: "La ficha de un equipo o de un jugador se pide entera y por su clave. El documento ya trae lo que la pantalla muestra: no hay uniones.",
    porque: [
      "Cada equipo es un documento y cada jugador otro, con estadísticas embebidas. Se lee por _id (código FIFA o equipo+dorsal) o con un filtro indexado.",
      "Nunca un find() sin limit: todo listado es paginado (RNF12). Un parámetro inválido es 400 y no llega a Mongo.",
    ],
    consulta: `equipos.count_documents({confederacion: "CONMEBOL"})
equipos.find({confederacion: "CONMEBOL"}).sort({_id: 1}).skip(0).limit(10)
equipos.find_one({_id: "ARG"})
jugadores.find({equipo_id: "ARG", posicion: "Delantero"},
               {_id: 1, nombre: 1, apellido: 1, dorsal: 1, posicion: 1}).sort({dorsal: 1})
jugadores.find_one({_id: "ARG-02"})`,
    nativos: [["mongo/indices", "Índices de la colección equipos"], ["mongo/explain", "Plan de ejecución (explain)"]],
    pasos: [
      {
        titulo: "Equipos de una confederación, con filtro y paginado", metodo: "GET", ruta: "/equipos?confederacion=CONMEBOL&tamanio_pagina=10", esperado: [200],
        explica: "Filtra por confederación y pagina. El total sale de count_documents con el mismo filtro.",
        render: (r) => h("div", {}, h("p", { class: "explica" }, `${r.json.total} equipos de CONMEBOL · página ${r.json.pagina}`),
          tabla([{ t: "Código", v: (e) => e._id }, { t: "Equipo", v: (e) => e.nombre }, { t: "Ranking FIFA", num: true, v: (e) => e.ranking_fifa },
            { t: "Jugadores", num: true, v: (e) => e.cantidad_jugadores }, { t: "Sede", v: (e) => (e.sede_mundial ? "sí" : "no") }], r.json.items)),
      },
      {
        titulo: "Ficha de un equipo, por su código FIFA", metodo: "GET", ruta: "/equipos/ARG", esperado: [200],
        explica: "Lectura por clave primaria: un solo documento, sin campos internos.",
        render: (r) => ficha([["Código", r.json._id], ["Nombre", r.json.nombre], ["Confederación", r.json.confederacion],
          ["Ranking FIFA", r.json.ranking_fifa], ["Jugadores", r.json.cantidad_jugadores], ["Sede del Mundial", r.json.sede_mundial ? "sí" : "no"]]),
      },
      {
        titulo: "Plantel filtrado por posición", metodo: "GET", ruta: "/equipos/ARG/jugadores?posicion=Delantero", esperado: [200],
        explica: "Primero confirma que el equipo existe (para no confundir 'equipo inexistente' con 'sin delanteros'), después lista con proyección.",
        despues: (r, ctx) => { ctx.jugador = r.json.items?.[0]?._id; },
        render: (r) => tabla([{ t: "Código", v: (j) => j._id }, { t: "Dorsal", num: true, v: (j) => j.dorsal }, { t: "Nombre", v: (j) => `${j.nombre} ${j.apellido}` }, { t: "Posición", v: (j) => j.posicion }], r.json.items),
      },
      {
        titulo: "Detalle de un jugador, con estadísticas embebidas", metodo: "GET", ruta: (ctx) => `/jugadores/${ctx.jugador || "ARG-02"}`, esperado: [200],
        explica: "Usa el primer jugador del paso anterior. Las estadísticas vienen dentro del mismo documento.",
        render: (r) => h("div", {}, ficha([["Código", r.json._id], ["Jugador", `${r.json.nombre} ${r.json.apellido}`], ["Dorsal", r.json.dorsal],
          ["Posición", r.json.posicion], ["Altura", r.json.altura_cm ? r.json.altura_cm + " cm" : null], ["Pie hábil", r.json.pie_habil]]),
          r.json.estadisticas ? h("div", { style: "margin-top:.6rem" }, ficha(Object.entries(r.json.estadisticas).map(([k, v]) => [k.replaceAll("_", " "), typeof v === "object" ? JSON.stringify(v) : v]))) : null),
      },
      { titulo: "Un equipo que no existe", metodo: "GET", ruta: "/equipos/XYZ", esperado: [404], explica: "Mongo respondió y no lo encontró: es 404, no una lista vacía disfrazada de éxito." },
      { titulo: "Una confederación que no existe", metodo: "GET", ruta: "/equipos?confederacion=NARNIA", esperado: [400], explica: "Se valida antes de consultar: Mongo ni se entera." },
    ],
  },

  neo4j: {
    base: "neo4j", titulo: "Partido y eventos conectados", menu: "Partido y eventos",
    bajada: "Un partido se entiende por lo que lo rodea: quiénes lo juegan, dónde y quién protagonizó cada evento. Son recorridos de relaciones, no uniones.",
    porque: [
      "Partido, Equipo, Sede, Evento y Jugador son nodos; DISPUTA, SE_JUEGA_EN, OCURRE_EN y PROTAGONIZA son relaciones.",
      "Los eventos con su jugador salen de recorrer dos relaciones seguidas desde el partido. Cypher parametrizado: nunca texto libre del usuario.",
    ],
    consulta: `MATCH (a:Equipo)-[ra:DISPUTA]->(p:Partido {codigo: $codigo})<-[rb:DISPUTA]-(b:Equipo)
WHERE ra.condicion = 'A' AND rb.condicion = 'B'
OPTIONAL MATCH (p)-[:SE_JUEGA_EN]->(s:Sede)
RETURN p.codigo, p.fecha, p.fase, a.codigo, a.nombre, b.codigo, b.nombre, s.nombre, s.ciudad

MATCH (p:Partido {codigo: $codigo})<-[:OCURRE_EN]-(ev:Evento)<-[:PROTAGONIZA]-(j:Jugador)
RETURN ev.codigo, ev.tipo, ev.minuto, j.codigo, j.nombre, j.apellido
ORDER BY ev.minuto ASC LIMIT $limite`,
    nativos: [["neo4j/eventos", "Recorrido en cypher-shell"], ["neo4j/vecinos", "Todo lo conectado a F2030-006"]],
    pasos: [
      {
        titulo: "Partido con sus dos equipos y la sede, en una consulta", metodo: "GET", ruta: `/partidos/${PARTIDO}`, esperado: [200],
        explica: "Un salto por relación desde el partido: DISPUTA hacia los equipos, SE_JUEGA_EN hacia la sede.",
        render: (r) => h("div", {}, ficha([["Partido", r.json.codigo], ["Fecha", r.json.fecha], ["Fase", r.json.fase], ["Sede", `${r.json.sede}, ${r.json.sede_ciudad}`]]),
          h("div", { style: "margin-top:.6rem" }, grafoPartido(r.json))),
      },
      {
        titulo: "Eventos del partido con su protagonista (dos relaciones)", metodo: "GET", ruta: `/partidos/${PARTIDO}/eventos`, esperado: [200],
        explica: "Partido ← OCURRE_EN ← Evento ← PROTAGONIZA ← Jugador. Comparar con Cassandra: mismo partido, otro patrón de acceso.",
        render: (r) => r.json.items.length ? grafoEventos(r.json.partido_codigo, r.json.items) : h("p", { class: "explica" }, "Sin eventos."),
      },
      {
        titulo: "Otro partido del mismo equipo", metodo: "GET", ruta: "/partidos/F2030-001", esperado: [200],
        explica: "Argentina disputa F2030-001 (URU vs ARG) y F2030-006: el mismo nodo Equipo está conectado a los dos partidos.",
        render: (r) => grafoPartido(r.json),
      },
      { titulo: "Un partido que no existe", metodo: "GET", ruta: "/partidos/F2030-999", esperado: [404], explica: "Neo4j respondió sin resultados: 404." },
      { titulo: "Un código mal formado", metodo: "GET", ruta: "/partidos/ARG-ESP", esperado: [400], explica: "El formato F2030-NNN se valida antes de armar la consulta." },
    ],
  },

  cassandra: {
    base: "cassandra", titulo: "Comentarios en vivo", menu: "Comentarios",
    bajada: "Durante un partido escriben miles de personas a la vez. La tabla está particionada por partido y bloque de 5 minutos para repartir esa escritura.",
    porque: [
      "PRIMARY KEY ((partido_id, bloque_horario), creado_en, comentario_id): cada bloque de 5 minutos es una partición y adentro ya viene ordenada por fecha.",
      "El precio: no existe 'todos los comentarios del partido'. Sin el bloque, la API ni siquiera arma la consulta (y nunca se usa ALLOW FILTERING).",
    ],
    consulta: `SELECT creado_en, comentario_id, usuario_id, usuario_nombre, contenido, estado, likes
FROM comentarios_por_bloque
WHERE partido_id = %s AND bloque_horario = %s LIMIT %s

-- publicar: comentario_id = uuid5(partido | bloque | clave_idempotencia)
INSERT INTO comentarios_por_bloque (partido_id, bloque_horario, creado_en, comentario_id, ...)
INSERT INTO comentarios_por_usuario (usuario_id, creado_en, comentario_id, partido_id, contenido)`,
    nativos: [["cassandra/tabla", "DESCRIBE TABLE comentarios_por_bloque"], ["cassandra/bloque-demo", `Filas del bloque de la demo (${BLOQUE_DEMO})`]],
    extra: (ctx) => {
      ctx.nombre = h("input", { value: "demo_grupo7", maxlength: 64, style: "padding:.35rem .5rem;border:1px solid var(--linea);border-radius:6px" });
      ctx.texto = h("input", { value: "¡Golazo! Comentario publicado en vivo desde la demo", maxlength: 280, style: "flex:1;min-width:18rem;padding:.35rem .5rem;border:1px solid var(--linea);border-radius:6px" });
      return h("div", { class: "tarjeta" }, h("h3", {}, "Comentario para publicar"),
        h("div", { class: "acciones", style: "margin:.2rem 0" }, h("label", {}, "Usuario ", ctx.nombre), ctx.texto),
        h("p", { class: "explica", style: "margin:0" }, `Se publica en el bloque ${BLOQUE_DEMO} (18:10 a 18:15), propio de la demo: no se mezcla con la muestra ni con la carga del Hito 13.`));
    },
    pasos: [
      {
        titulo: "Feed del bloque 18:00 a 18:05", metodo: "GET", ruta: `/partidos/${PARTIDO}/comentarios?bloque_horario=${BLOQUE}&limite=10`, esperado: [200],
        explica: "Una sola partición, leída completa y ya ordenada por la clave de clustering (más nuevos primero).",
        render: (r) => feedComentarios(r.json.items),
      },
      {
        titulo: "Feed del bloque siguiente, 18:05 a 18:10", metodo: "GET", ruta: `/partidos/${PARTIDO}/comentarios?bloque_horario=203006181805&limite=10`, esperado: [200],
        explica: "Otra partición. Incluye un comentario pendiente de moderación.",
        render: (r) => feedComentarios(r.json.items),
      },
      {
        titulo: "Pedir comentarios sin bloque", metodo: "GET", ruta: `/partidos/${PARTIDO}/comentarios?limite=10`, esperado: [422],
        explica: "No se puede: el bloque es parte de la clave de partición. Es el precio de poder repartir la escritura.",
      },
      {
        titulo: "Publicar un comentario", metodo: "POST", modifica: true, esperado: [201],
        ruta: `/partidos/${PARTIDO}/comentarios?bloque_horario=${BLOQUE_DEMO}`,
        antes: (ctx) => { ctx.clave = "demo-" + Date.now(); },
        cuerpo: (ctx) => ({ usuario_id: "demo-g7", usuario_nombre: ctx.nombre?.value || "demo_grupo7", contenido: ctx.texto?.value || "Comentario de la demo", clave_idempotencia: ctx.clave }),
        explica: "El cliente manda una clave de idempotencia; el comentario_id sale de esa clave.",
        despues: (r, ctx) => { ctx.id1 = r.json.comentario_id; },
        render: (r, ctx) => ficha([["comentario_id", r.json.comentario_id], ["clave", ctx.clave], ["creado_en", String(r.json.creado_en).slice(0, 23)]]),
      },
      {
        titulo: "Reintentar el mismo envío (misma clave)", metodo: "POST", modifica: true, esperado: [201],
        ruta: `/partidos/${PARTIDO}/comentarios?bloque_horario=${BLOQUE_DEMO}`,
        cuerpo: (ctx) => ({ usuario_id: "demo-g7", usuario_nombre: ctx.nombre?.value || "demo_grupo7", contenido: ctx.texto?.value || "Comentario de la demo", clave_idempotencia: ctx.clave }),
        explica: "Como un celular que no recibió la respuesta y vuelve a mandar.",
        verificar: (r, ctx) => r.json.comentario_id === ctx.id1,
        render: (r, ctx) => h("div", {}, ficha([["comentario_id", r.json.comentario_id], ["¿Mismo id que el envío anterior?", r.json.comentario_id === ctx.id1 ? "sí" : "NO"]])),
      },
      {
        titulo: "Leer el bloque de la demo", metodo: "GET", ruta: `/partidos/${PARTIDO}/comentarios?bloque_horario=${BLOQUE_DEMO}&limite=20`, esperado: [200],
        explica: "Contamos cuántas filas quedaron con ese comentario_id.",
        render: (r, ctx) => {
          const filas = ctx.id1 ? r.json.items.filter((c) => c.comentario_id === ctx.id1).length : null;
          return h("div", {},
            filas !== null ? h("div", { class: "aviso-caja", style: "margin-bottom:.6rem" },
              h("b", {}, `Filas con el comentario_id ${ctx.id1.slice(0, 8)}…: ${filas}. `),
              filas > 1
                ? "Es el hallazgo del Hito 12: el id se repite, pero creado_en también es parte de la clave primaria y se toma en cada request, así que el reintento escribe una fila nueva. Está documentado en docs/integridad_y_limitaciones.md."
                : "El reintento no duplicó la fila.") : null,
            feedComentarios(r.json.items, ctx.id1));
        },
      },
    ],
  },

  redis: {
    base: "redis", titulo: "Sesiones y caché", menu: "Sesiones y caché",
    bajada: "Datos que valen por un rato: la sesión del usuario y la caché de lectura de un partido. Vencen solos con TTL y la caché se invalida con DEL.",
    porque: [
      "Claves fixture2030:<dominio>:<id>. La sesión es un Hash con TTL de 30 min; la caché del partido, un String con TTL de 60 s.",
      "Ausente y vencida se ven igual desde Redis: la API da un solo 404 y no inventa la diferencia. El token de sesión vive en el Hash pero nunca sale en la respuesta.",
    ],
    consulta: `HGETALL fixture2030:sesion:{usuario_id}      + TTL (el campo token se descarta)
GET     fixture2030:cache:partido:{codigo}    → 404 si no está (cache miss)
DEL     fixture2030:cache:partido:{codigo}    → habia_valor = (borradas > 0)`,
    nativos: [["redis/claves", "TTL y HGETALL con redis-cli"]],
    pasos: [
      {
        titulo: "Sembrar la sesión y la caché", control: "redis/sembrar", esperado: ["ok"],
        explica: "Lo mismo que scripts/redis/sembrar.sh. La caché vence a los 60 s: por eso se siembra justo antes de mostrarla.",
      },
      {
        titulo: "Sesión de un usuario, con su tiempo de vida", metodo: "GET", ruta: "/sesiones/user-00001", esperado: [200],
        explica: "Redis devuelve el Hash y el TTL. Fijate que no aparece el token.",
        verificar: (r) => !("token" in r.json),
        render: (r) => h("div", { class: "ficha" }, h("div", {}, h("span", {}, "Vence en"), r.json.segundos_restantes ? ttlVivo(r.json.segundos_restantes) : h("b", {}, "sin TTL")),
          ficha([["Usuario", r.json.usuario_id], ["Rol", r.json.rol], ["Estado", r.json.estado], ["Páginas vistas", r.json.paginas_vistas], ["¿Token en la respuesta?", "token" in r.json ? "SÍ" : "no"]])),
      },
      {
        titulo: "Caché del partido: acierto", metodo: "GET", ruta: `/partidos/${PARTIDO}/cache`, esperado: [200],
        explica: "La pantalla del partido lee primero de acá.",
        render: (r) => h("pre", { class: "consulta" }, (() => { try { return JSON.stringify(JSON.parse(r.json.contenido), null, 2); } catch { return r.json.contenido; } })()),
      },
      {
        titulo: "Invalidar la caché (DEL)", metodo: "DELETE", ruta: `/partidos/${PARTIDO}/cache`, esperado: [200], modifica: true,
        explica: "Cuando cambia el partido, se borra la caché.", verificar: (r) => r.json.habia_valor === true,
        render: (r) => ficha([["habia_valor", String(r.json.habia_valor)]]),
      },
      { titulo: "Caché del partido: fallo (cache miss)", metodo: "GET", ruta: `/partidos/${PARTIDO}/cache`, esperado: [404], explica: "Un cache miss es un 404 esperado, no un error del sistema." },
      {
        titulo: "Invalidar otra vez", metodo: "DELETE", ruta: `/partidos/${PARTIDO}/cache`, esperado: [200],
        explica: "Idempotente: invalidar algo ya invalidado no es un error.", verificar: (r) => r.json.habia_valor === false,
        render: (r) => ficha([["habia_valor", String(r.json.habia_valor)]]),
      },
      { titulo: "Sesión que no existe (o que ya venció)", metodo: "GET", ruta: "/sesiones/user-99999", esperado: [404], explica: "Mismo 404 para 'no existe' y 'venció': Redis no los distingue." },
      { titulo: "Volver a sembrar la caché para el resto de la demo", control: "redis/sembrar-cache", esperado: ["ok"], explica: "La deja como estaba (TTL 60 s)." },
    ],
  },

  influxdb: {
    base: "influxdb", titulo: "Estadísticas en el tiempo", menu: "Estadísticas en vivo",
    bajada: "Posesión, pases y tiros llegan como puntos con fecha. Se consultan por ventana de tiempo y se agregan con la función que corresponde a cada campo.",
    porque: [
      "Measurement estadisticas con tags partido_id, equipo_id y sede, y campos posesion_pct (muestra), pases_completados y tiros (contadores acumulados).",
      "posesion_pct se promedia (AVG); los contadores acumulados se agregan con MAX. Pedir SUM de un acumulado es un 400: daría un número sin sentido.",
    ],
    consulta: `SELECT time, equipo_id, posesion_pct, pases_completados, tiros
FROM estadisticas
WHERE partido_id = 'F2030-006' AND equipo_id = 'ARG'
  AND time >= '2030-06-18T18:00:00Z' AND time < '2030-06-18T18:05:00Z'
ORDER BY time LIMIT 50

SELECT equipo_id, AVG(posesion_pct) AS valor FROM estadisticas WHERE ... GROUP BY equipo_id`,
    nativos: [["influx/puntos", "Puntos de F2030-006 con influxdb3 query"]],
    pasos: [
      {
        titulo: "Ventana 18:00 a 18:05 de Argentina", metodo: "GET", ruta: `/partidos/${PARTIDO}/estadisticas?equipo_id=ARG&${VENTANA}`, esperado: [200],
        explica: "Los puntos crudos de la ventana, sin agregar.", despues: (r, ctx) => { ctx.arg = r.json.items; },
        render: (r) => graficoPosesion([{ nombre: "ARG", color: "var(--serie-1)", puntos: r.json.items }]),
      },
      {
        titulo: "La misma ventana de España, para comparar", metodo: "GET", ruta: `/partidos/${PARTIDO}/estadisticas?equipo_id=ESP&${VENTANA}`, esperado: [200],
        explica: "Otra serie (otro valor del tag equipo_id).", despues: (r, ctx) => { ctx.esp = r.json.items; },
        render: (r, ctx) => {
          const series = [{ nombre: "ARG", color: "var(--serie-1)", puntos: ctx.arg || [] }, { nombre: "ESP", color: "var(--serie-2)", puntos: r.json.items }].filter((x) => x.puntos.length);
          return h("div", {}, graficoPosesion(series), h("details", { class: "json" }, h("summary", {}, "Ver los puntos como tabla"), tablaPuntos(series)));
        },
      },
      {
        titulo: "Posesión promedio de Argentina (AVG)", metodo: "GET", esperado: [200],
        ruta: `/partidos/${PARTIDO}/estadisticas/agregacion?equipo_id=ARG&${VENTANA}&campo=posesion_pct&funcion=avg`,
        explica: "posesion_pct es una muestra: se promedia.", render: (r) => ficha([["AVG(posesion_pct)", r.json.valor === null ? "–" : r.json.valor.toFixed(2) + " %"]]),
      },
      {
        titulo: "Tiros de Argentina en la ventana (MAX)", metodo: "GET", esperado: [200],
        ruta: `/partidos/${PARTIDO}/estadisticas/agregacion?equipo_id=ARG&${VENTANA}&campo=tiros&funcion=max`,
        explica: "tiros es un contador acumulado: el último valor (MAX) es el total.", render: (r) => ficha([["MAX(tiros)", r.json.valor]]),
      },
      {
        titulo: "Sumar un contador acumulado (SUM)", metodo: "GET", esperado: [400],
        ruta: `/partidos/${PARTIDO}/estadisticas/agregacion?equipo_id=ARG&${VENTANA}&campo=tiros&funcion=sum`,
        explica: "1 + 2 + 3 = 6 tiros sería falso: la API lo rechaza en vez de devolver una cifra sin sentido.",
      },
      {
        titulo: "Ventana invertida (desde ≥ hasta)", metodo: "GET", esperado: [400],
        ruta: `/partidos/${PARTIDO}/estadisticas?equipo_id=ARG&desde=2030-06-18T18:05:00Z&hasta=2030-06-18T18:00:00Z`,
        explica: "Se valida antes de consultar InfluxDB.",
      },
    ],
  },

  iris: {
    base: "iris", titulo: "El partido como objeto, y su estado", menu: "Objeto y estado",
    bajada: "El panel operativo necesita el partido completo (árbitro y eventos) y cambiar su estado sin romper reglas. Eso vive adentro de IRIS, con consistencia fuerte.",
    porque: [
      "Partido, Arbitro, Jugador y Evento son clases persistentes con herencia de Persona. El detalle se navega como objeto (partido.Arbitro, partido.Eventos), no se reconstruye con SQL desde afuera.",
      "El estado va Pendiente → EnJuego → Finalizado y lo valida Partido.CambiarEstado(). Una transición ilegal es 409; pedir el estado actual no cambia nada (idempotente).",
    ],
    consulta: `##class(Fixture.ApiSupport).ObtenerPartidoDetalle("F2030-006")
    partido = ##class(Fixture.Partido).CodigoIdxOpen(codigo)
    partido.Arbitro.Nombre, partido.Eventos.GetAt(i).Jugador.Nombre

##class(Fixture.ApiSupport).CambiarEstadoPartido(codigo, nuevo)
    → partido.CambiarEstado(nuevo)   (máquina de estados del Hito 9)`,
    nativos: [["iris/sql", "Los mismos objetos vistos como tabla SQL"]],
    pasos: [
      {
        titulo: "Objeto completo del partido", metodo: "GET", ruta: `/partidos/${PARTIDO}/entidad-compleja`, esperado: [200],
        explica: "Una llamada: IRIS navega el árbitro y la colección de eventos y devuelve el objeto armado.",
        render: (r) => h("div", {}, ficha([["Partido", r.json.codigo], ["Local", r.json.local], ["Visitante", r.json.visitante], ["Sede", r.json.sede],
          ["Estado", h("span", { class: "estado-partido " + r.json.estado }, r.json.estado)], ["Árbitro", r.json.arbitro]]),
          h("div", { style: "margin-top:.6rem" }, tabla([{ t: "Minuto", num: true, v: (e) => e.minuto + "'" }, { t: "Evento", v: (e) => e.tipo }, { t: "Jugador", v: (e) => e.jugador }], r.json.eventos))),
      },
      {
        titulo: "Volver un partido Finalizado a EnJuego", metodo: "PATCH", ruta: "/partidos/F2030-001/estado", cuerpo: () => ({ nuevo_estado: "EnJuego" }), esperado: [409],
        explica: "F2030-001 ya terminó. La regla está en el modelo de IRIS: 409 y no cambia nada.",
      },
      {
        titulo: "Pedir el estado que ya tiene", metodo: "PATCH", ruta: `/partidos/${PARTIDO}/estado`, cuerpo: () => ({ nuevo_estado: "EnJuego" }), esperado: [200],
        explica: "Idempotente: reintentar no es un error.", verificar: (r) => r.json.sin_cambios === true,
        render: (r) => ficha([["Antes", r.json.estado_anterior], ["Ahora", r.json.estado_actual], ["sin_cambios", String(r.json.sin_cambios)]]),
      },
      { titulo: "Un estado que no existe", metodo: "PATCH", ruta: `/partidos/${PARTIDO}/estado`, cuerpo: () => ({ nuevo_estado: "Suspendido" }), esperado: [400], explica: "Se valida antes de llamar a IRIS." },
      { titulo: "Un partido que IRIS no tiene", metodo: "GET", ruta: "/partidos/F2030-999/entidad-compleja", esperado: [404], explica: "IRIS respondió que no existe: 404." },
      {
        titulo: "Transición válida: EnJuego → Finalizado", metodo: "PATCH", ruta: `/partidos/${PARTIDO}/estado`, cuerpo: () => ({ nuevo_estado: "Finalizado" }), esperado: [200],
        modifica: true, opcional: true,
        explica: "Cambia el dato de verdad. Después de mostrarlo, la demo deja F2030-006 otra vez EnJuego sola (restaura IRIS), así los otros flujos no se rompen.",
        render: (r) => h("div", {}, ficha([["Antes", r.json.estado_anterior], ["Ahora", r.json.estado_actual]]),
          h("p", { class: "explica", style: "margin:.5rem 0 0" }, "Restaurando IRIS en segundo plano (F2030-006 vuelve a EnJuego)…")),
        despues: () => { control("iris/restaurar"); },
      },
      {
        titulo: "Restaurar los partidos de IRIS", control: "iris/restaurar", esperado: ["ok"], modifica: true, opcional: true,
        explica: "Vuelve F2030-006 a EnJuego y F2030-001 a Finalizado (Fixture.ApiSupport.SembrarPartidosF2030).",
      },
    ],
  },

  falla: {
    base: "redis", titulo: "Cae Redis, y se cae solo Redis", menu: "Falla controlada", sinSmoke: true,
    bajada: "Detenemos el contenedor de Redis de verdad (no es un mock). Lo que depende de Redis responde 503 o 504; todo lo demás sigue andando. Después lo levantamos y se recupera solo, sin reiniciar la API.",
    porque: [
      "Cada ruta termina en un solo adaptador: una base caída no arrastra a las otras.",
      "Una base caída es 503 y una que no responde a tiempo es 504; nunca un 200 vacío. En Grafana, el estado de Redis pasa a CAÍDA en hasta ~25 s.",
    ],
    consulta: `docker compose stop redis      (en fixture2030-hito-10-api-integrada)
... pruebas ...
docker compose start redis`,
    nativos: [],
    extra: (ctx) => h("div", { class: "grilla dos" }, vigiaRedis(ctx),
      h("div", { class: "tarjeta" }, h("h3", {}, "El mismo momento en Grafana"), panelGrafana(3, "Estado de salud por base", 190), h("div", { style: "height:.6rem" }), panelGrafana(14, "Fallas de infraestructura por base", 220))),
    pasos: [
      { titulo: "Sembrar la sesión de Redis", control: "redis/sembrar", esperado: ["ok"], explica: "Para comprobar al final que la sesión sobrevive a la caída (vence a los 30 min)." },
      { titulo: "Detener Redis", control: "redis/detener", esperado: ["ok"], modifica: true, explica: "docker compose stop redis.", antes: (ctx) => { ctx.t0 = Date.now(); } },
      { titulo: "Sesión de usuario (Redis)", metodo: "GET", ruta: "/sesiones/user-00001", esperado: [503, 504], explica: "Lo que depende de Redis: 503 o 504, nunca un 200 vacío. Tarda unos 4 s: es el timeout de 2 s más un reintento." },
      { titulo: "Ficha de equipo (MongoDB)", metodo: "GET", ruta: "/equipos/ARG", esperado: [200], explica: "Sigue respondiendo." },
      { titulo: "Eventos del partido (Neo4j)", metodo: "GET", ruta: `/partidos/${PARTIDO}/eventos`, esperado: [200], explica: "Sigue respondiendo." },
      { titulo: "Comentarios (Cassandra)", metodo: "GET", ruta: `/partidos/${PARTIDO}/comentarios?bloque_horario=${BLOQUE}&limite=3`, esperado: [200], explica: "Sigue respondiendo." },
      { titulo: "Estadísticas (InfluxDB)", metodo: "GET", ruta: `/partidos/${PARTIDO}/estadisticas?equipo_id=ARG&${VENTANA}`, esperado: [200], explica: "Sigue respondiendo." },
      { titulo: "Objeto del partido (IRIS)", metodo: "GET", ruta: `/partidos/${PARTIDO}/entidad-compleja`, esperado: [200], explica: "Sigue respondiendo." },
      {
        // /salud/listo reutiliza el chequeo de los ultimos 10 s: para la demo se fuerza uno nuevo.
        titulo: "Salud de la API, chequeo nuevo", metodo: "GET", ruta: "/salud?forzar=true", esperado: [200],
        explica: "degraded: la API sigue atendiendo, con una dependencia abajo. Es lo mismo que Prometheus lee como database_up.",
        verificar: (r) => r.json.estado === "degraded" && r.json.dependencias.redis.estado === "down",
        render: (r) => ficha(Object.entries(r.json.dependencias).map(([k, v]) => [k, v.estado === "up" ? "arriba" : "CAÍDA"]).concat([["estado general", r.json.estado]])),
      },
      {
        titulo: "Esperar a que Prometheus vea la caída", esperado: ["ok"],
        explica: "Prometheus raspa /metrics de la API cada 15 s: database_up{database=\"redis\"} pasa a 0. En Grafana, Redis pasa a CAÍDA.",
        accion: async (ctx) => {
          if (!(await promHay())) return SIN_MONITOREO;
          const ms = await esperarA(async () => (await promql('database_up{database="redis"}'))[0]?.value[1] === "0", 45000);
          return ms === null ? { ok: false, salida: "Prometheus no vio la caída en 45 s. Revisar el target fixture-api en la sección 8." }
            : { ok: true, salida: `Prometheus registró database_up{database="redis"} = 0 (${segDesde(ctx.t0)}).` };
        },
      },
      {
        titulo: "Esperar la alerta BaseDeDatosCaida en firing", esperado: ["ok"], opcional: true,
        explica: "La regla pide 1 min seguido en 0 (for: 1m), evaluada cada 15 s: tarda entre 1 y 2 min. Solo si hay tiempo; si no, mostrar la evidencia ya corrida.",
        accion: async (ctx) => {
          if (!(await promHay())) return SIN_MONITOREO;
          const ms = await esperarA(async () => (await estadoRegla("BaseDeDatosCaida", "redis")) === "firing", 180000, 3000);
          return ms === null ? { ok: false, salida: "La alerta no llegó a firing en 3 min (¿Redis sigue detenido?)." }
            : { ok: true, salida: `BaseDeDatosCaida{database="redis"} en firing (${segDesde(ctx.t0)}). Se ve en ${CONFIG.prometheus}/alerts.` };
        },
      },
      { titulo: "Levantar Redis", control: "redis/iniciar", esperado: ["ok"], modifica: true, explica: "docker compose start redis." },
      {
        titulo: "Esperar a que la API vea a Redis otra vez", esperado: ["ok"], explica: "Consulta /salud?forzar=true cada segundo, hasta 30 s.",
        accion: async () => {
          const inicio = Date.now();
          while (Date.now() - inicio < 30000) {
            const r = await llamar("GET", "/salud?forzar=true");
            if (r.json?.dependencias?.redis?.estado === "up") return { ok: true, salida: `Redis arriba otra vez a los ${((Date.now() - inicio) / 1000).toFixed(1)} s, sin reiniciar la API.` };
            await esperar(1000);
          }
          return { ok: false, salida: "Redis no volvió en 30 s. Revisar con docker compose ps en el Hito 10." };
        },
      },
      {
        titulo: "Sesión de usuario otra vez", metodo: "GET", ruta: "/sesiones/user-00001", esperado: [200],
        explica: "La sesión sigue ahí: Redis la guardó en su volumen al detenerse.",
        render: (r) => h("div", { class: "ficha" }, h("div", {}, h("span", {}, "Vence en"), r.json.segundos_restantes ? ttlVivo(r.json.segundos_restantes) : h("b", {}, "–")), ficha([["Usuario", r.json.usuario_id], ["Estado", r.json.estado]])),
      },
      {
        titulo: "Esperar a que Prometheus vea a Redis arriba", esperado: ["ok"],
        explica: "Cierra el ciclo en el monitoreo: database_up vuelve a 1 y la alerta se resuelve sola.",
        accion: async (ctx) => {
          if (!(await promHay())) return SIN_MONITOREO;
          const ms = await esperarA(async () => (await promql('database_up{database="redis"}'))[0]?.value[1] === "1", 45000);
          return ms === null ? { ok: false, salida: "Prometheus no vio a Redis arriba en 45 s." }
            : { ok: true, salida: `Prometheus registró database_up{database="redis"} = 1 otra vez (${segDesde(ctx.t0)}).` };
        },
      },
    ],
  },
};

// --- Ejecucion de un paso -----------------------------------------------------

async function ejecutarPaso(seccion, i, paso, ctx, nodo) {
  nodo.dataset.estado = "corriendo";
  const cuerpo = nodo.querySelector(".paso-cuerpo");
  cuerpo.textContent = "";
  cuerpo.append(h("p", { class: "explica" }, paso.explica || "", paso.modifica ? h("span", { class: "modifica" }, "modifica datos") : null), h("p", { class: "explica" }, "Ejecutando…"));
  if (paso.antes) paso.antes(ctx);

  let ok, statusTexto, detalle;
  if (paso.control || paso.accion) {
    const r = paso.control ? await control(paso.control) : await paso.accion(ctx);
    ok = !!r.ok;
    statusTexto = r.omitido ? "omitido" : ok ? "ok" : "falló";
    detalle = [h("div", { class: "traza" }, h("span", { class: "status " + (r.omitido ? "s4" : ok ? "s2" : "s5") }, statusTexto), r.ms !== undefined ? h("span", { class: "mono" }, fmtMs(r.ms)) : null,
      h("span", { class: "veredicto " + (ok ? "ok" : "mal") }, r.omitido ? "— se saltea" : ok ? "✓ como se esperaba" : "✗ no salió")), r.salida ? terminal(r.salida) : null];
  } else {
    const ruta = typeof paso.ruta === "function" ? paso.ruta(ctx) : paso.ruta;
    const r = await llamar(paso.metodo, ruta, paso.cuerpo ? paso.cuerpo(ctx) : undefined);
    const statusOk = paso.esperado.includes(r.status);
    let extraOk = true;
    if (statusOk && paso.verificar) { try { extraOk = !!paso.verificar(r, ctx); } catch { extraOk = false; } }
    ok = statusOk && extraOk;
    if (statusOk && r.status < 300 && paso.despues) paso.despues(r, ctx);
    nodo.querySelector(".paso-ruta").textContent = "";
    nodo.querySelector(".paso-ruta").append(h("span", { class: "metodo " + paso.metodo }, paso.metodo), ruta);
    let vista = null;
    if (r.status >= 400 || r.status === 0) vista = errorApi(r);
    else if (paso.render) { try { vista = paso.render(r, ctx); } catch (e) { vista = h("div", { class: "error-api" }, "No se pudo dibujar la respuesta: " + e.message); } }
    const cls = r.status >= 500 || r.status === 0 ? "s5" : r.status >= 400 ? "s4" : "s2";
    detalle = [
      h("div", { class: "traza" }, h("span", { class: "status " + cls }, r.status || "—"), h("span", { class: "mono" }, fmtMs(r.ms)),
        h("span", { class: "veredicto " + (ok ? "ok" : "mal") }, ok ? "✓ como se esperaba" : statusOk ? "✗ status correcto, contenido inesperado" : `✗ se esperaba ${paso.esperado.join(" o ")}`),
        r.requestId ? h("span", { class: "mono" }, "request_id " + r.requestId.slice(0, 8) + "…") : null),
      vista,
      h("details", { class: "json" }, h("summary", {}, "Respuesta JSON"), h("pre", {}, typeof r.json === "string" ? r.json : JSON.stringify(r.json, null, 2))),
    ];
    statusTexto = r.status;
  }
  cuerpo.textContent = "";
  cuerpo.append(h("p", { class: "explica" }, paso.explica || "", paso.modifica ? h("span", { class: "modifica" }, "modifica datos") : null), ...detalle.filter(Boolean));
  nodo.dataset.estado = ok ? "ok" : "mal";
  registrar(seccion, i, ok, statusTexto);
  return ok;
}

// --- Secciones -----------------------------------------------------------------

const CONTEXTOS = {};

function renderFlujo(id) {
  const f = FLUJOS[id];
  const ctx = (CONTEXTOS[id] ||= {});
  const nodosPasos = [];
  const salidaNativa = h("div");
  const pasos = f.pasos.map((p, i) => {
    const nodo = h("div", { class: "paso", "data-estado": RESULTADOS[id]?.[i] ? (RESULTADOS[id][i].ok ? "ok" : "mal") : "pendiente" },
      h("div", { class: "paso-cab" },
        h("div", { class: "paso-num" }, String.fromCharCode(97 + i)),
        h("div", {}, h("div", { class: "paso-titulo" }, p.titulo, p.opcional ? h("span", { class: "modifica" }, "opcional") : null),
          h("code", { class: "paso-ruta" }, p.metodo ? [h("span", { class: "metodo " + p.metodo }, p.metodo), typeof p.ruta === "function" ? p.ruta(ctx) : p.ruta] : p.control ? `acción: ${p.control}` : "acción local")),
        h("span", { class: "esperado" }, "espera " + p.esperado.join(" o ")),
        h("button", { class: "boton secundario", onclick: (ev) => { ev.target.disabled = true; ejecutarPaso(id, i, p, ctx, nodo).finally(() => (ev.target.disabled = false)); } }, "Ejecutar")),
      h("div", { class: "paso-cuerpo" }));
    nodosPasos.push(nodo);
    return nodo;
  });
  const botonTodo = h("button", { class: "boton" + (id === "falla" ? " peligro" : ""), onclick: async () => {
    botonTodo.disabled = true;
    for (let i = 0; i < f.pasos.length; i++) {
      if (f.pasos[i].opcional) continue;
      nodosPasos[i].scrollIntoView({ block: "nearest", behavior: "smooth" });
      await ejecutarPaso(id, i, f.pasos[i], ctx, nodosPasos[i]);
    }
    botonTodo.disabled = false;
  } }, id === "falla" ? "Correr la prueba de falla completa" : "Correr el flujo completo");

  return h("section", { class: "seccion" },
    h("h1", {}, f.titulo, " ", etiquetaBase(f.base)),
    h("p", { class: "bajada" }, f.bajada),
    h("div", { class: "grilla dos" },
      h("div", { class: "tarjeta porque", style: `border-left-color:${BASES[f.base].color}` }, h("h3", {}, "Por qué esta base"), f.porque.map((t) => h("p", {}, t))),
      h("div", { class: "tarjeta" }, h("h3", {}, id === "falla" ? "Qué se ejecuta" : "Lo que corre en la base (adaptador)"), h("pre", { class: "consulta" }, f.consulta))),
    f.extra ? h("div", { style: "margin-top:1rem" }, f.extra(ctx)) : null,
    h("div", { class: "acciones" }, botonTodo,
      f.nativos.map(([clave, etiqueta]) => h("button", { class: "boton secundario", onclick: async (ev) => {
        ev.target.disabled = true;
        salidaNativa.textContent = "";
        salidaNativa.append(h("p", { class: "explica" }, "Consultando adentro de la base…"));
        const r = await nativo(clave);
        salidaNativa.textContent = "";
        salidaNativa.append(h("div", { class: "tarjeta" }, h("h3", {}, "Adentro de la base: ", etiqueta),
          h("p", { class: "explica mono", style: "white-space:pre-wrap" }, r.consulta), terminal(r.salida || "(sin salida)"),
          h("p", { class: "explica", style: "margin:.4rem 0 0" }, `${r.ok ? "ok" : "falló"} · ${fmtMs(r.ms)} (incluye docker exec)`)));
        ev.target.disabled = false;
      } }, "Mirar adentro: " + etiqueta))),
    salidaNativa,
    id === "falla" ? h("p", { class: "aviso-caja" }, "Si la prueba se corta a la mitad, apretá ", h("b", {}, "Levantar Redis"), " (paso l) para no dejar Redis detenido. «Correr la prueba completa» tarda menos de 1 min y no espera la alerta. Para mostrar la alerta en firing: ejecutar a mano «Detener Redis» y después «Esperar la alerta» (1 a 2 min), y recién ahí seguir.") : null,
    h("div", { class: "pasos" }, pasos));
}

// Un partido, seis bases: el navegador hace varias requests en paralelo y cada una termina en un solo adaptador.
function renderPartido() {
  const cont = h("div", { class: "centro" });
  const widget = (base, titulo, col) => {
    const origen = h("div", { class: "origen" }, etiquetaBase(base));
    const cuerpo = h("div", {}, h("p", { class: "explica" }, "Cargando…"));
    const el = h("div", { class: "widget " + col, style: `--base:${BASES[base].color}` }, origen, h("h3", {}, titulo), cuerpo);
    cont.append(el);
    return {
      poner(r, nodo) {
        origen.querySelectorAll(".mono").forEach((x) => x.remove());
        origen.prepend(h("span", { class: "mono" }, r.map((x) => `${x.status} · ${fmtMs(x.ms)}`).join("  ")));
        cuerpo.textContent = "";
        const malo = r.find((x) => x.status >= 400 || x.status === 0);
        cuerpo.append(malo && !nodo ? errorApi(malo) : nodo);
      },
    };
  };
  const wEnc = widget("neo4j", "Partido", "col-7");
  const wEst = widget("iris", "Estado y árbitro", "col-5");
  const wEq = widget("mongodb", "Los equipos", "col-6");
  const wEv = widget("neo4j", "Eventos", "col-6");
  const wSt = widget("influxdb", "Posesión, 18:00 a 18:05", "col-7");
  const wSe = widget("redis", "Sesión y caché", "col-5");
  const wCo = widget("cassandra", "Comentarios del bloque 18:00", "col-12");

  const cargar = async () => {
    const R = (m, r) => llamar(m, r);
    const p = (...xs) => Promise.all(xs);
    p(R("GET", `/partidos/${PARTIDO}`)).then(([r]) => wEnc.poner([r], r.status === 200 ? h("div", {},
      h("div", { class: "marcador" }, h("div", { class: "equipo-marcador" }, h("b", {}, r.json.equipo_a), h("span", {}, r.json.equipo_a_nombre)), h("span", { class: "vs" }, "vs"),
        h("div", { class: "equipo-marcador" }, h("b", {}, r.json.equipo_b), h("span", {}, r.json.equipo_b_nombre))),
      ficha([["Código", r.json.codigo], ["Fecha", r.json.fecha], ["Fase", r.json.fase], ["Sede", `${r.json.sede} · ${r.json.sede_ciudad}`]])) : null));
    p(R("GET", `/partidos/${PARTIDO}/entidad-compleja`)).then(([r]) => wEst.poner([r], r.status === 200 ? h("div", {},
      h("p", {}, h("span", { class: "estado-partido " + r.json.estado }, r.json.estado)),
      ficha([["Árbitro", r.json.arbitro], ["Eventos en el objeto", r.json.eventos.length], ["Local", r.json.local], ["Visitante", r.json.visitante]])) : null));
    p(R("GET", "/equipos/ARG"), R("GET", "/equipos/ESP")).then((rs) => wEq.poner(rs, rs.every((x) => x.status === 200) ?
      tabla([{ t: "Equipo", v: (e) => `${e._id} · ${e.nombre}` }, { t: "Confederación", v: (e) => e.confederacion }, { t: "Ranking FIFA", num: true, v: (e) => e.ranking_fifa }, { t: "Plantel", num: true, v: (e) => e.cantidad_jugadores }], rs.map((x) => x.json)) : null));
    p(R("GET", `/partidos/${PARTIDO}/eventos`)).then(([r]) => wEv.poner([r], r.status === 200 ?
      tabla([{ t: "Minuto", num: true, v: (e) => e.minuto + "'" }, { t: "Evento", v: (e) => e.tipo }, { t: "Jugador", v: (e) => `${e.jugador_nombre} ${e.jugador_apellido} (${e.jugador_codigo})` }], r.json.items) : null));
    p(R("GET", `/partidos/${PARTIDO}/estadisticas?equipo_id=ARG&${VENTANA}`), R("GET", `/partidos/${PARTIDO}/estadisticas?equipo_id=ESP&${VENTANA}`)).then((rs) => wSt.poner(rs,
      rs.every((x) => x.status === 200) ? graficoPosesion([{ nombre: "ARG", color: "var(--serie-1)", puntos: rs[0].json.items }, { nombre: "ESP", color: "var(--serie-2)", puntos: rs[1].json.items }]) : null));
    p(R("GET", "/sesiones/user-00001"), R("GET", `/partidos/${PARTIDO}/cache`)).then(([ses, cache]) => {
      if (ses.status >= 500 || cache.status >= 500) return wSe.poner([ses, cache], null);
      wSe.poner([ses, cache], h("div", {},
        ses.status === 200 ? h("div", { class: "ficha" }, h("div", {}, h("span", {}, "Sesión user-00001 vence en"), r_ttl(ses))) : h("p", {}, "Sesión user-00001: no hay (404, venció o no se sembró)."),
        h("p", { style: "margin:.6rem 0 0" }, "Caché del partido: ", h("b", {}, cache.status === 200 ? "acierto (200)" : "fallo de caché (404)"),
          cache.status === 404 ? h("span", { class: "explica" }, " · la caché dura 60 s") : null)));
    });
    p(R("GET", `/partidos/${PARTIDO}/comentarios?bloque_horario=${BLOQUE}&limite=10`)).then(([r]) => wCo.poner([r], r.status === 200 ? feedComentarios(r.json.items) : null));
  };
  const r_ttl = (ses) => ses.json.segundos_restantes ? ttlVivo(ses.json.segundos_restantes) : h("b", {}, "sin TTL");
  cargar();
  return h("section", { class: "seccion" },
    h("h1", {}, "Un partido, seis bases"),
    h("p", { class: "bajada" }, `Todo lo que se ve de ${PARTIDO} (Argentina vs España) en una pantalla. Cada recuadro es una request distinta a la API y termina en un solo adaptador: `,
      h("b", {}, "ninguna request combina dos bases"), ". Lo que las une es el código del partido. Arriba a la derecha de cada recuadro: base, status y tiempo."),
    h("div", { class: "acciones" }, h("button", { class: "boton", onclick: () => { document.querySelector("#principal").replaceChildren(renderPartido()); } }, "Volver a cargar"),
      h("button", { class: "boton secundario", onclick: async (ev) => { ev.target.disabled = true; await control("redis/sembrar"); document.querySelector("#principal").replaceChildren(renderPartido()); } }, "Sembrar sesión y caché, y recargar")),
    cont);
}

// Monitoreo: Prometheus (consultas en vivo por /prom) y Grafana (paneles embebidos del dashboard del Hito 13).
function renderMonitoreo() {
  const aviso = h("div");
  const targets = h("div", {}, h("p", { class: "explica" }, "Consultando…"));
  const bases = h("div", {}, h("p", { class: "explica" }, "Consultando…"));
  const reglas = h("div", {}, h("p", { class: "explica" }, "Consultando…"));
  const global = h("div");
  const progreso = h("span", { class: "explica" });
  const num = (res, db) => { const x = res.find((r) => r.metric.database === db); return x ? Number(x.value[1]) : NaN; };
  const fmt = (v, dec = 2) => (isNaN(v) ? "–" : v.toFixed(dec));
  const CONSULTAS = {
    up: "database_up",
    ops: "sum by (database) (rate(database_operations_total[1m]))",
    p95: "histogram_quantile(0.95, sum by (le, database) (rate(database_query_duration_seconds_bucket[1m])))",
    err: "sum by (database) (rate(database_errors_total[1m]))",
    rps: "sum(rate(api_http_requests_total[1m]))",
    p5xx: 'sum(rate(api_http_requests_total{clase="5xx"}[1m])) / sum(rate(api_http_requests_total[1m]))',
  };

  cadaTanto(async () => {
    if (!(await promHay())) {
      aviso.replaceChildren(h("div", { class: "error-api" }, h("b", {}, "Prometheus no responde. "),
        "Levantarlo con monitoreo/iniciar_monitoreo_demo.sh (ver README). Mientras tanto quedan las capturas de fixture2030-hito-13-monitoreo/evidencia/dashboards/."));
      return;
    }
    aviso.replaceChildren();
    try {
      const t = await promGet("/api/v1/targets?state=active");
      targets.replaceChildren(tabla([
        { t: "Job", v: (x) => h("code", {}, x.labels.job) }, { t: "Mide", v: (x) => `${x.labels.componente || ""} (${x.labels.capa || ""})` },
        { t: "Estado", v: (x) => h("span", {}, h("b", { style: `color:${x.health === "up" ? "var(--ok)" : "var(--mal)"}` }, x.health.toUpperCase()),
          x.lastError ? h("div", { class: "explica", style: "margin:0;font-size:.75rem" }, x.lastError) : null) },
        { t: "Raspado", num: true, v: (x) => `hace ${Math.max(0, Math.round((Date.now() - Date.parse(x.lastScrape)) / 1000))} s` },
      ], t.activeTargets));
      const [up, ops, p95, err, rps, p5xx] = await Promise.all(Object.values(CONSULTAS).map(promql));
      bases.replaceChildren(tabla([
        { t: "Base", v: (db) => etiquetaBase(db) },
        { t: "database_up", v: (db) => h("b", { style: `color:${num(up, db) === 1 ? "var(--ok)" : "var(--mal)"}` }, num(up, db) === 1 ? "1 · arriba" : num(up, db) === 0 ? "0 · CAÍDA" : "sin dato") },
        { t: "Operaciones/s", num: true, v: (db) => fmt(num(ops, db)) },
        { t: "p95 (ms)", num: true, v: (db) => fmt(num(p95, db) * 1000, 1) },
        { t: "Fallas/s", num: true, v: (db) => fmt(num(err, db), 3) },
      ], ["mongodb", "neo4j", "cassandra", "redis", "influxdb", "iris"]));
      const vrps = rps[0] ? Number(rps[0].value[1]) : NaN, v5 = p5xx[0] ? Number(p5xx[0].value[1]) : NaN;
      global.replaceChildren(ficha([["Requests/s a la API", fmt(vrps)], ["Proporción de 5xx", isNaN(v5) ? "sin 5xx" : (v5 * 100).toFixed(1) + " %"], ["Ventana", "último minuto"]]));
      const g = await promGet("/api/v1/rules?type=alert");
      reglas.replaceChildren(tabla([
        { t: "Regla", v: (r) => h("code", {}, r.name) }, { t: "Condición", v: (r) => h("span", { class: "mono", style: "font-size:.75rem" }, r.query.length > 70 ? r.query.slice(0, 70) + "…" : r.query) },
        { t: "for", v: (r) => (r.duration ? r.duration / 60 + " min" : "–") }, { t: "Estado", v: (r) => chipRegla(r.state) },
        { t: "Qué", v: (r) => r.alerts.map((a) => a.labels.database || a.labels.ruta || a.labels.job || "").filter(Boolean).join(", ") },
      ], g.groups.flatMap((x) => x.rules)));
    } catch (e) {
      aviso.replaceChildren(h("div", { class: "error-api" }, "Error consultando Prometheus: " + e.message));
    }
  }, 5000);

  const botonTrafico = h("button", { class: "boton exito", onclick: async () => {
    botonTrafico.disabled = true;
    const c = await generarTrafico(30, (c, resto) => { progreso.textContent = `${c.total} requests · 2xx ${c["2xx"]} · 4xx ${c["4xx"]} · 5xx ${c["5xx"]} · quedan ${Math.ceil(resto / 1000)} s`; });
    progreso.textContent = `Listo: ${c.total} requests (2xx ${c["2xx"]}, 4xx ${c["4xx"]}, 5xx ${c["5xx"]}). Prometheus lo muestra en el próximo raspado (cada 15 s).`;
    botonTrafico.disabled = false;
  } }, "Generar tráfico durante 30 s");

  return h("section", { class: "seccion" },
    h("h1", {}, "Monitoreo ", etiquetaBase("monitoreo")),
    h("p", { class: "bajada" }, "Prometheus raspa cada 15 s el /metrics de la API (que mide las seis bases desde adentro) y los exporters de Redis, MongoDB y el host Docker. Grafana consulta a Prometheus. Esta página lee los mismos datos de Prometheus en vivo y embebe los paneles del dashboard del Hito 13."),
    aviso,
    h("div", { class: "acciones" }, botonTrafico,
      h("a", { class: "boton secundario", href: `${CONFIG.grafana}/d/fixture2030/fixture2030?orgId=1&refresh=15s&kiosk`, target: "_blank", rel: "noopener", style: "text-decoration:none" }, "Abrir el dashboard completo en Grafana"),
      h("a", { class: "boton secundario", href: `${CONFIG.prometheus}/targets`, target: "_blank", rel: "noopener", style: "text-decoration:none" }, "Prometheus: targets"),
      h("a", { class: "boton secundario", href: `${CONFIG.prometheus}/alerts`, target: "_blank", rel: "noopener", style: "text-decoration:none" }, "Prometheus: alertas"),
      progreso),
    h("div", { class: "grilla dos" },
      h("div", { class: "tarjeta" }, h("h3", {}, "Las seis bases según Prometheus"), global, h("div", { style: "height:.6rem" }), bases,
        h("details", { class: "json" }, h("summary", {}, "Ver las consultas PromQL"), h("pre", { class: "consulta" }, Object.values(CONSULTAS).join("\n")))),
      h("div", { class: "tarjeta" }, h("h3", {}, "Targets que raspa Prometheus"), targets,
        h("p", { class: "explica", style: "margin:.5rem 0 0" }, "Neo4j, Cassandra, InfluxDB e IRIS no tienen exporter: se miden a través de la API (database_up y latencia por adaptador). Ver docs/inventario_de_componentes.md."))),
    h("h2", { style: "font-family:'Big Shoulders',sans-serif;margin:1.4rem 0 .6rem" }, "Grafana: el dashboard del Hito 13"),
    h("div", { class: "grilla dos" },
      panelGrafana(3, "Estado de salud por base", 200), panelGrafana(4, "Targets de Prometheus", 200),
      panelGrafana(9, "Requests por segundo por ruta", 300), panelGrafana(10, "Operaciones por segundo por base", 300),
      panelGrafana(7, "Latencia p95 por base", 300), panelGrafana(14, "Fallas de infraestructura por base", 300)),
    h("div", { class: "tarjeta", style: "margin-top:1rem" }, h("h3", {}, "Reglas de alerta (evaluadas cada 15 s)"), reglas,
      h("p", { class: "explica", style: "margin:.5rem 0 0" }, "Umbrales y qué hacer con cada una: docs/alertas_y_umbral.md del Hito 13.")));
}

// Preparacion: lista de control antes de la defensa y "correr todos los flujos".
function renderPreparacion() {
  const lista = h("div");
  const matriz = h("div");
  const fila = (estado, titulo, detalle, arreglo) => h("div", { class: "chequeo" },
    h("span", { class: "icono", "aria-label": estado }, estado === "ok" ? "✅" : estado === "aviso" ? "⚠️" : estado === "info" ? "ℹ️" : "❌"),
    h("div", {}, titulo, detalle ? h("small", {}, detalle) : null), arreglo || h("span"));
  const botonArreglo = (texto, accion) => h("button", { class: "boton secundario", onclick: async (ev) => { ev.target.disabled = true; await control(accion); revisar(); } }, texto);

  async function revisar() {
    lista.replaceChildren(h("p", { class: "explica" }, "Revisando…"));
    const [est, vivo, salud, ses, cache, p6, p1] = await Promise.all([
      fetch("/control/estado").then((r) => r.json()).catch(() => null),
      llamar("GET", "/salud/vivo"), llamar("GET", "/salud?forzar=true"), llamar("GET", "/sesiones/user-00001"), llamar("GET", `/partidos/${PARTIDO}/cache`),
      llamar("GET", `/partidos/${PARTIDO}/entidad-compleja`), llamar("GET", "/partidos/F2030-001/entidad-compleja"),
    ]);
    const filas = [];
    filas.push(fila(est?.docker ? "ok" : "mal", "Docker responde", est?.docker ? null : "Abrir Docker Desktop y esperar a que diga Engine running."));
    const caidos = (est?.h10 || []).filter((c) => !c.arriba);
    filas.push(fila(est && !caidos.length ? "ok" : "mal", "Los seis contenedores del Hito 10 están corriendo",
      caidos.length ? "Abajo: " + caidos.map((c) => `${c.nombre} (${c.estado})`).join(", ") + ". En el Hito 10: docker compose up -d" : (est?.h10 || []).map((c) => c.nombre.replace("h10-", "")).join(" · ")));
    const h9 = est?.iris_h9;
    filas.push(h9?.arriba
      ? fila("mal", "El IRIS del Hito 9 está corriendo", "fixture2030-iris ocupa el puerto 1972 que necesita el IRIS del Hito 10. Detenerlo no borra nada.",
        botonArreglo("Detener IRIS del Hito 9", "iris-h9/detener"))
      : fila("ok", "El IRIS del Hito 9 no ocupa el puerto 1972", h9 && h9.estado !== "no existe" ? `fixture2030-iris: ${h9.estado}` : null));
    const simu = await pedir("/control/admin/yo");
    const simuOk = simu.status === 200 && simu.json.configurado && simu.json.carga;
    filas.push(fila(simuOk ? "ok" : "mal", "Simulador de partidos (fixture) listo",
      simu.status !== 200 ? `No está: ${simu.json?.detalle || simu.json?.mensaje || simu.status}.`
        : !simu.json.carga ? "Falta API_TOKEN_CARGA en el .env del Hito 10 (la API no acepta escrituras de carga): ver su .env.example y reiniciar la API."
          : !simu.json.configurado ? "Falta DEMO_ADMIN_CLAVE en fixture2030-demo-en-vivo/.env."
            : "Escribe por las rutas /carga de la API. Clave de admin en fixture2030-demo-en-vivo/.env."));
    filas.push(fila(vivo.status === 200 ? "ok" : "mal", "La API responde en el puerto 8000", vivo.status === 200 ? null : "En el Hito 10: bash scripts/iniciar_api.sh (en su propia terminal)"));
    const deps = salud.json?.dependencias || {};
    const abajo = Object.entries(deps).filter(([, d]) => d.estado !== "up").map(([k]) => k);
    filas.push(fila(salud.status === 200 && !abajo.length ? "ok" : "mal", "Las seis bases responden a la API",
      salud.status === 200 ? Object.entries(deps).map(([k, d]) => `${k} ${d.estado} ${d.ms} ms`).join(" · ") : "Sin datos de /salud"));
    filas.push(fila(est?.token_influx ? "ok" : "mal", "Token de InfluxDB generado", est?.token_influx ? null : "Correr bash scripts/sembrar_datos.sh en el Hito 10"));
    const resto = ses.status === 200 ? ses.json.segundos_restantes : 0;
    filas.push(fila(resto > 900 ? "ok" : resto > 0 ? "aviso" : "mal", "Sesión de Redis vigente (vence a los 30 min)",
      ses.status === 200 ? `Quedan ${Math.floor(resto / 60)} min ${resto % 60} s.` : "No hay sesión: sembrar Redis.", botonArreglo("Sembrar Redis", "redis/sembrar")));
    filas.push(fila(cache.status === 200 ? "ok" : "info", "Caché de F2030-006 (vence a los 60 s)", cache.status === 200 ? "Presente." : "Vencida: es normal. La sección Redis la vuelve a sembrar.", botonArreglo("Sembrar caché", "redis/sembrar-cache")));
    const irisOk = p6.json?.estado === "EnJuego" && p1.json?.estado === "Finalizado";
    filas.push(fila(irisOk ? "ok" : "mal", "Partidos de IRIS en su estado de demo",
      `F2030-006: ${p6.json?.estado || p6.status} (debe ser EnJuego) · F2030-001: ${p1.json?.estado || p1.status} (debe ser Finalizado)`, botonArreglo("Restaurar IRIS", "iris/restaurar")));
    const mon = est && est.grafana && est.prometheus;
    filas.push(fila(mon ? "ok" : "mal", "Monitoreo del Hito 13: Prometheus y Grafana",
      mon ? `Prometheus en ${CONFIG.prometheus}, Grafana en ${CONFIG.grafana}.`
        : `${est?.prometheus ? "" : "Prometheus no responde. "}${est?.grafana ? "" : `Grafana no responde en ${CONFIG.grafana}. `}Correr bash fixture2030-demo-en-vivo/monitoreo/iniciar_monitoreo_demo.sh`));
    if (est?.prometheus) {
      // Prometheus esta en Docker y entra a la API por host.docker.internal:8000: el firewall de Windows lo puede bloquear.
      let t = null;
      try { t = (await promGet("/api/v1/targets?state=active")).activeTargets; } catch { /* queda null */ }
      const caidos = (t || []).filter((x) => x.health !== "up");
      filas.push(fila(t && !caidos.length ? "ok" : "mal", "Prometheus raspa todos sus targets",
        !t ? "No se pudo leer /api/v1/targets." : caidos.length ? caidos.map((x) => `${x.labels.job}: ${x.lastError || x.health}`).join(" · ") + (caidos.some((x) => x.labels.job === "fixture-api") ? " · Si es fixture-api, revisar el firewall de Windows para el puerto 8000." : "")
          : t.map((x) => x.labels.job).join(" · ")));
    }
    document.querySelector("#enlace-grafana").classList.toggle("apagado", !(est && est.grafana));
    document.querySelector("#enlace-prometheus").classList.toggle("apagado", !(est && est.prometheus));
    lista.replaceChildren(...filas);
  }

  async function correrTodo(ev) {
    ev.target.disabled = true;
    const ids = Object.keys(FLUJOS).filter((k) => !FLUJOS[k].sinSmoke);
    const filas = [];
    for (const id of ids) {
      const f = FLUJOS[id];
      const ctx = (CONTEXTOS[id] ||= {});
      const resultados = [];
      for (let i = 0; i < f.pasos.length; i++) {
        if (f.pasos[i].opcional) continue;
        matriz.replaceChildren(h("p", { class: "explica" }, `Corriendo ${BASES[f.base].nombre}: ${f.pasos[i].titulo}…`));
        const nodo = h("div", {}, h("code", { class: "paso-ruta" }), h("div", { class: "paso-cuerpo" }));
        const ok = await ejecutarPaso(id, i, f.pasos[i], ctx, nodo);
        resultados.push({ titulo: f.pasos[i].titulo, ok, status: RESULTADOS[id][i].status, esperado: f.pasos[i].esperado.join(" o ") });
      }
      filas.push({ id, f, resultados });
    }
    matriz.replaceChildren(h("table", { class: "datos matriz" },
      h("thead", {}, h("tr", {}, h("th", {}, "Base"), h("th", {}, "Flujo"), h("th", { class: "num" }, "Pasos bien"), h("th", {}, "Detalle"))),
      h("tbody", {}, filas.map(({ f, resultados }) => {
        const bien = resultados.filter((x) => x.ok).length;
        return h("tr", {}, h("td", {}, etiquetaBase(f.base)), h("td", {}, f.menu), h("td", { class: "num " + (bien === resultados.length ? "ok" : "mal") }, `${bien}/${resultados.length}`),
          h("td", {}, resultados.map((x) => h("div", { style: "font-size:.82rem" }, h("span", { class: x.ok ? "veredicto ok" : "veredicto mal" }, x.ok ? "✓ " : "✗ "), `${x.titulo} `, h("span", { class: "mono", style: "color:var(--suave)" }, `(${x.status}, espera ${x.esperado})`)))));
      }))),
      h("p", { class: "explica", style: "margin-top:.6rem" }, `Corrido a las ${hora()}. No incluye la falla controlada ni los pasos opcionales que cambian IRIS.`));
    ev.target.disabled = false;
  }

  revisar();
  return h("section", { class: "seccion" },
    h("h1", {}, "Preparación"),
    h("p", { class: "bajada" }, "Antes de empezar: que todo esté arriba y con los datos de laboratorio. Después, correr todos los flujos de una vez y confirmar que cada uno da lo esperado, incluidos los errores."),
    h("div", { class: "grilla dos" },
      h("div", { class: "tarjeta" }, h("h3", {}, "Lista de control"), lista, h("div", { class: "acciones" }, h("button", { class: "boton secundario", onclick: revisar }, "Revisar de nuevo"))),
      h("div", { class: "tarjeta" }, h("h3", {}, "Todos los flujos, de punta a punta"),
        h("p", { class: "explica" }, "Corre cada paso de las seis bases contra la API real y compara el status con el esperado: los casos buenos y los errores que la API tiene que dar (400, 404, 409, 422)."),
        h("p", { class: "explica" }, "Publica dos comentarios en el bloque de la demo y vuelve a sembrar la caché de Redis. No toca IRIS ni detiene nada."),
        h("div", { class: "acciones" }, h("button", { class: "boton exito", onclick: correrTodo }, "Correr todos los flujos")))),
    h("div", { class: "tarjeta", style: "margin-top:1rem" }, h("h3", {}, "Resultado"), matriz),
    h("div", { class: "tarjeta", style: "margin-top:1rem" }, h("h3", {}, "Atajos"),
      h("p", { class: "explica", style: "margin:0" }, "Teclas 0 a 9: cambiar de sección. A+ / A−: tamaño de letra para el proyector. Cada sección tiene «Correr el flujo completo» y botones «Mirar adentro» que muestran el dato guardado en la base.")));
}

// --- Navegacion, salud y arranque ------------------------------------------------

// El fixture (tecla F) va arriba y fuera de la numeracion: las teclas 0-9 siguen siendo las mismas.
const SECCIONES = [
  { id: "fixture", titulo: "Fixture 2030", sub: "Simulador en vivo", tecla: "F", render: renderFixture },
  { id: "endpoints", titulo: "Endpoints de la API", sub: "Para qué sirve cada uno", tecla: "E", render: renderEndpoints },
  { id: "preparacion", titulo: "Preparación", render: renderPreparacion },
  { id: "partido", titulo: "Un partido, seis bases", render: renderPartido },
  ...["mongodb", "neo4j", "cassandra", "redis", "influxdb", "iris"].map((id) => ({ id, titulo: FLUJOS[id].menu, base: id, render: () => renderFlujo(id) })),
  { id: "monitoreo", titulo: "Monitoreo", base: "monitoreo", render: renderMonitoreo, separada: true },
  { id: "falla", titulo: "Falla controlada", base: "redis", render: () => renderFlujo("falla") },
];
const NUMERADAS = SECCIONES.filter((x) => !x.tecla);
let actual = location.hash.slice(1) || "fixture";

function pintarMenu() {
  const menu = document.querySelector("#menu");
  const enCurso = actual.startsWith("vivo/") ? "fixture" : actual;
  menu.replaceChildren(...SECCIONES.flatMap((sec) => {
    const n = NUMERADAS.indexOf(sec);
    const res = Object.values(RESULTADOS[sec.id] || {});
    const marca = res.length ? h("span", { class: "resultado", title: "pasos bien / ejecutados" }, res.every((x) => x.ok) ? `✓ ${res.length}` : `✗ ${res.filter((x) => !x.ok).length}`) : null;
    const boton = h("button", { "aria-current": sec.id === enCurso ? "true" : "false", onclick: () => ir(sec.id) },
      h("span", { class: "tecla" }, sec.tecla || String(n)), sec.base ? h("span", { class: "marca-base", style: `background:${BASES[sec.base].color}` }) : null,
      h("span", {}, sec.titulo, sec.sub || (sec.base && sec.id !== "falla" && sec.id !== "monitoreo") ? h("small", { style: "display:block;font-size:.72rem;opacity:.7" }, sec.sub || BASES[sec.base].nombre) : null), marca);
    return sec.separada || n === 0 || n === 2 ? [h("hr"), boton] : [boton];  // (Fixture y Endpoints van arriba, sin numero)
  }));
}
function ir(id) {
  // "vivo/F2030-101" es la vista de un partido del fixture (no tiene entrada propia en el menu).
  const vivo = /^vivo\/F2030-\d{3}$/.test(id || "");
  const sec = vivo ? null : SECCIONES.find((x) => x.id === id) || SECCIONES[0];
  actual = vivo ? id : sec.id;
  limpiezas.forEach((f) => f());
  limpiezas = [];
  history.replaceState(null, "", "#" + actual);
  document.querySelector("#principal").replaceChildren(vivo ? renderVivo(id.slice(5)) : sec.render());
  pintarMenu();
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", () => { if (location.hash.slice(1) !== actual) ir(location.hash.slice(1)); });
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "f" || e.key === "F") return ir("fixture");
  if (e.key === "e" || e.key === "E") return ir("endpoints");
  if (/^\d$/.test(e.key) && Number(e.key) < NUMERADAS.length) ir(NUMERADAS[Number(e.key)].id);
});


// Tamano de letra para el proyector
let tam = Number(localStorage.getItem("tam-letra")) || 16;
const aplicarTam = () => { document.documentElement.style.fontSize = tam + "px"; localStorage.setItem("tam-letra", tam); };
document.querySelector("#letra-mas").onclick = () => { tam = Math.min(24, tam + 1); aplicarTam(); };
document.querySelector("#letra-menos").onclick = () => { tam = Math.max(12, tam - 1); aplicarTam(); };
aplicarTam();

// Barra de salud: /salud?forzar=true cada 5 s (no usa el resultado guardado de la API).
const ORDEN = ["mongodb", "neo4j", "cassandra", "redis", "influxdb", "iris"];
const barra = document.querySelector("#salud");
const pildoras = { api: barra.querySelector('[data-base="api"]') };
// Con el tiempo del chequeo de cada base (la API lo mide con perf_counter).
const msPildora = {};
for (const b of ORDEN) {
  msPildora[b] = h("small");
  pildoras[b] = h("span", { class: "pildora", "data-base": b }, h("i"), BASES[b].nombre, msPildora[b]);
  barra.append(pildoras[b]);
}
async function salud() {
  const r = await llamar("GET", "/salud?forzar=true");
  pildoras.api.dataset.estado = r.status === 200 ? "up" : "down";
  for (const b of ORDEN) {
    const d = r.json?.dependencias?.[b];
    pildoras[b].dataset.estado = d ? d.estado : "";
    msPildora[b].textContent = d && d.estado === "up" ? fmtMs(d.ms) : "";
    pildoras[b].title = d ? `${BASES[b].nombre}: ${d.estado} (${fmtMs(d.ms)})` : "sin datos (¿la API está levantada?)";
  }
}
salud();
setInterval(salud, 5000);
// Enlaces de monitoreo (URL segun servidor.py) y atenuados si el Hito 13 no esta levantado.
actualizarAdmin(); // fixture.js: sesion de admin (en Redis) para el simulador de partidos
setInterval(actualizarAdmin, 60000);
configLista.then(() => {
  document.querySelector("#enlace-grafana").href = `${CONFIG.grafana}/d/fixture2030/fixture2030?orgId=1&refresh=15s`;
  document.querySelector("#enlace-prometheus").href = `${CONFIG.prometheus}/targets`;
  ir(actual);
});
fetch("/control/estado").then((r) => r.json()).then((est) => {
  document.querySelector("#enlace-grafana").classList.toggle("apagado", !est.grafana);
  document.querySelector("#enlace-prometheus").classList.toggle("apagado", !est.prometheus);
}).catch(() => {});
