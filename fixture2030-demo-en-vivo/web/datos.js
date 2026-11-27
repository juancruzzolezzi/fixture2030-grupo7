/* "Ver datos": una ventana por base que muestra lo que guardo, para cualquier persona, con la forma
 * de su modelo: comentarios en columnas (Cassandra), jugadas como grafo (Neo4j), una serie en el tiempo
 * (InfluxDB), claves con vencimiento (Redis), un objeto con sus partes (IRIS) y documentos (MongoDB).
 * Todo se lee por la API, y se vuelve a leer cada 3 s mientras la ventana esta abierta. */
"use strict";

const SVG_NS = "http://www.w3.org/2000/svg";
function s(tag, attrs, ...hijos) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) el.setAttribute(k, v);
  for (const hijo of hijos.flat()) if (hijo !== null && hijo !== undefined) el.append(hijo instanceof Node ? hijo : document.createTextNode(String(hijo)));
  return el;
}
const hhmm = (iso) => (iso || "").slice(11, 19);
const COLOR_A = "#2a78d6", COLOR_B = "#eb6834";

const VISTAS = {
  cassandra: { titulo: "Comentarios de los hinchas", modelo: "Columnas anchas",
    explica: "Cassandra guarda los comentarios en filas agrupadas por partición: cada partición es un partido y un bloque de 5 minutos, y adentro las filas van ordenadas por hora, de la más nueva a la más vieja. Así puede recibir cientos por segundo sin trabarse.",
    pintar: pintarCassandra },
  neo4j: { titulo: "Jugadas del partido", modelo: "Grafo",
    explica: "Neo4j guarda cada jugada como un punto conectado con líneas: el jugador que la hizo, el partido donde ocurrió y su equipo. Así se puede recorrer quién hizo qué sin buscar en tablas.",
    pintar: pintarNeo4j },
  influxdb: { titulo: "Estadísticas segundo a segundo", modelo: "Serie de tiempo",
    explica: "InfluxDB guarda un punto por segundo y por equipo (y otro por región para la audiencia). Para mirar el partido entero, los resume por minuto.",
    pintar: pintarInflux },
  redis: { titulo: "Marcador en vivo y sesiones", modelo: "Clave → valor, con vencimiento",
    explica: "Redis guarda datos chicos y muy consultados en memoria: cada cosa es una clave con su valor, y se borra sola cuando vence. El marcador dura 60 s; la sesión de cada hincha, 30 minutos sin actividad.",
    pintar: pintarRedis },
  iris: { titulo: "Estado oficial del partido", modelo: "Objeto",
    explica: "IRIS guarda el partido como un objeto con sus partes: el árbitro, y los eventos como hijos del partido. El objeto controla sus propias reglas: el estado solo avanza Pendiente → En juego → Finalizado.",
    pintar: pintarIris },
  mongodb: { titulo: "Equipos y jugadores", modelo: "Documentos",
    explica: "MongoDB guarda cada equipo y cada jugador como un documento, con sus estadísticas adentro. Al terminar el partido se le suman goles, tarjetas y partidos jugados.",
    pintar: pintarMongo },
};

function abrirDatos(base, contexto) {
  const vista = VISTAS[base];
  const cuerpo = h("div", { class: "datos-cuerpo" }, h("p", { class: "explica" }, "Leyendo por la API…"));
  const hora = h("span", { class: "datos-hora" });
  const dlg = h("dialog", { class: "modal-datos", style: `--base:${BASES[base].color}` },
    h("div", { class: "datos-cab" },
      h("div", {}, etiquetaBase(base), h("span", { class: "datos-modelo" }, vista.modelo)),
      h("button", { class: "boton-cerrar", "aria-label": "Cerrar", onclick: () => dlg.close() }, "✕")),
    h("h2", {}, vista.titulo), h("p", { class: "datos-explica" }, vista.explica), cuerpo, hora);
  let abierta = true;
  dlg.addEventListener("close", () => { abierta = false; dlg.remove(); });
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });  // clic afuera
  document.body.append(dlg);
  dlg.showModal();
  const ctx = { estado: {} };
  const vuelta = async () => {
    if (!abierta) return;
    const { partido, st } = contexto();
    try {
      await vista.pintar(cuerpo, partido, st, ctx);
      hora.textContent = `Leído por la API a las ${new Date().toLocaleTimeString("es-AR", { hour12: false })} · se actualiza solo`;
    } catch (e) { console.warn(e); }
    if (abierta) setTimeout(vuelta, 3000);
  };
  vuelta();
}

const sinDatos = (texto) => h("p", { class: "datos-vacio" }, texto || "Todavía no hay datos: simulá el partido.");

// --- Cassandra: filas en columnas, por particion ---
async function pintarCassandra(cuerpo, p, st, ctx) {
  const bloques = Object.entries(st?.bloques || {}).sort();
  if (!bloques.length) return cuerpo.replaceChildren(sinDatos());
  if (!ctx.estado.bloque || !st.bloques[ctx.estado.bloque]) ctx.estado.bloque = bloques.at(-1)[0];
  const b = ctx.estado.bloque;
  const r = await leer(`/partidos/${p.codigo}/comentarios?bloque_horario=${b}&limite=25`);
  const hm = (x) => `${x.slice(8, 10)}:${x.slice(10)}`;
  const elegir = (x) => { ctx.estado.bloque = x; pintarCassandra(cuerpo, p, st, ctx); };
  cuerpo.replaceChildren(
    h("div", { class: "particiones" }, h("span", { class: "vol-titulo" }, "Particiones (partido + bloque de 5 min) · elegí una"),
      h("div", { class: "chips" }, bloques.map(([x, n]) => h("button", { class: "chip" + (x === b ? " activa" : ""), onclick: () => elegir(x) },
        `${hm(x)} · ${miles(n)}`)))),
    h("div", { class: "tabla-columnar" },
      h("div", { class: "clave-particion" }, h("span", {}, "Clave de partición"), h("b", {}, `${p.codigo}  ·  bloque ${hm(b)}`),
        h("small", {}, `${miles(st.bloques[b])} comentarios en esta partición · se muestran los 25 más nuevos`)),
      r.status === 200 && r.json.items.length ? h("table", { class: "columnas" },
        h("thead", {}, h("tr", {}, h("th", { class: "col-clave" }, "hora ↓ (orden)"), h("th", {}, "hincha"), h("th", {}, "país"), h("th", {}, "comentario"))),
        h("tbody", {}, r.json.items.map((c) => h("tr", {},
          h("td", { class: "col-clave mono" }, hhmm(c.creado_en)), h("td", {}, c.usuario_nombre),
          h("td", {}, h("span", { class: "chip-pais" }, paisDe(c.usuario_id))), h("td", {}, c.contenido)))))
        : sinDatos(r.status === 200 ? "Esta partición todavía está vacía." : `La API respondió ${r.status}.`)));
}

// --- Neo4j: jugadas como grafo (jugador → jugada → partido, y el equipo de cada jugador) ---
async function pintarNeo4j(cuerpo, p) {
  const [pa, ev] = await Promise.all([leer(`/partidos/${p.codigo}`), leer(`/partidos/${p.codigo}/eventos?limite=100`)]);
  if (pa.status !== 200) return cuerpo.replaceChildren(sinDatos());
  const A = pa.json.equipo_a, B = pa.json.equipo_b;
  const eventos = ev.status === 200 ? ev.json.items : [];
  const W = 960, H = 540, cx = W / 2, cy = H / 2;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "grafo-datos", role: "img", "aria-label": "Grafo de las jugadas del partido" });
  const lineas = s("g", {}), nodos = s("g", {});
  svg.append(lineas, nodos);
  const linea = (x1, y1, x2, y2, clase) => lineas.append(s("line", { x1, y1, x2, y2, class: clase }));
  const nodo = (x, y, r, clase, texto, sub) => {
    const g = s("g", { class: "nodo " + clase });
    g.append(s("circle", { cx: x, cy: y, r }), s("text", { x, y: y + (sub ? -2 : 4), "text-anchor": "middle" }, texto));
    if (sub) g.append(s("text", { x, y: y + 12, "text-anchor": "middle", class: "sub" }, sub));
    nodos.append(g);
  };
  const equipoDeEv = (e) => (e.jugador_codigo || "").split("-")[0];
  const deA = eventos.filter((e) => equipoDeEv(e) === A), deB = eventos.filter((e) => equipoDeEv(e) !== A);
  const posTeam = { [A]: [80, cy], [B]: [W - 80, cy] };
  linea(...posTeam[A], cx, cy, "rel-disputa"); linea(...posTeam[B], cx, cy, "rel-disputa");
  const jugadores = {};
  const ubicar = (lista, desde, hasta, equipo) => lista.forEach((e, i) => {
    const ang = (desde + (hasta - desde) * ((i + 0.5) / Math.max(lista.length, 1))) * Math.PI / 180;
    const ex = cx + 165 * Math.cos(ang), ey = cy + 165 * Math.sin(ang) * 0.95;
    linea(ex, ey, cx, cy, "rel-ocurre");
    if (!jugadores[e.jugador_codigo]) {
      const jx = cx + 300 * Math.cos(ang), jy = cy + 235 * Math.sin(ang);
      jugadores[e.jugador_codigo] = { x: jx, y: jy, e, equipo };
      linea(jx, jy, ...posTeam[equipo], "rel-pertenece");
    }
    const j = jugadores[e.jugador_codigo];
    linea(j.x, j.y, ex, ey, "rel-protagoniza");
    nodo(ex, ey, 21, "evento", ICONO[e.tipo] || "•", `${e.minuto}'`);
  });
  ubicar([...deA].sort((x, y) => x.minuto - y.minuto), 112, 248, A);
  ubicar([...deB].sort((x, y) => x.minuto - y.minuto), -68, 68, B);
  for (const j of Object.values(jugadores)) nodo(j.x, j.y, 26, "jugador " + (j.equipo === A ? "eq-a" : "eq-b"), j.e.jugador_apellido.slice(0, 11), j.equipo);
  nodo(...posTeam[A], 38, "equipo eq-a", A, pa.json.equipo_a_nombre.slice(0, 12));
  nodo(...posTeam[B], 38, "equipo eq-b", B, pa.json.equipo_b_nombre.slice(0, 12));
  nodo(cx, cy, 46, "partido", `${A} vs ${B}`, pa.json.sede_ciudad || "");
  cuerpo.replaceChildren(
    h("div", { class: "leyenda-grafo" },
      h("span", {}, h("i", { class: "ley partido" }), "Partido"), h("span", {}, h("i", { class: "ley equipo" }), "Equipo"),
      h("span", {}, h("i", { class: "ley jugador" }), "Jugador"), h("span", {}, h("i", { class: "ley evento" }), "Jugada (gol, tarjeta, cambio)"),
      h("span", {}, h("i", { class: "ley-linea" }), "relación: jugó en, protagonizó, ocurrió en")),
    eventos.length ? svg : h("div", {}, svg, sinDatos("El partido ya está en el grafo; las jugadas aparecen a medida que pasan.")));
}

// --- InfluxDB: una serie en el tiempo ---
async function pintarInflux(cuerpo, p, st) {
  if (!st?.instante) return cuerpo.replaceChildren(sinDatos());
  const A = p.local, B = p.visitante;
  const hasta = new Date(Date.parse(st.instante) + 60000).toISOString().slice(0, 19) + "Z";
  const v = `desde=${p.kickoff_utc}&hasta=${hasta}`;
  const [sa, sb, au] = await Promise.all([leer(`/partidos/${p.codigo}/estadisticas/por-minuto?equipo_id=${A}&${v}`),
    leer(`/partidos/${p.codigo}/estadisticas/por-minuto?equipo_id=${B}&${v}`), leer(`/partidos/${p.codigo}/audiencia?${v}`)]);
  if (sa.status !== 200 || !sa.json.items.length) return cuerpo.replaceChildren(sinDatos());
  const t0 = Date.parse(p.kickoff_utc);
  const min = (t) => { const x = (Date.parse(t + (t.endsWith("Z") ? "" : "Z")) - t0) / 60000; return x > 45 ? x - 15 : x; };
  const serie = (r) => r.json.items.map((x) => ({ m: min(x.minuto), v: x.posesion_pct, pases: x.pases_completados, tiros: x.tiros, n: x.muestras }));
  const a = serie(sa), b = sb.status === 200 ? serie(sb) : [];
  const W = 900, H = 260, m = { i: 46, d: 90, a: 14, b: 28 }, xMax = Math.max(90, st.fin || 90);
  const X = (x) => m.i + (x / xMax) * (W - m.i - m.d), Y = (y) => H - m.b - ((Math.max(20, Math.min(80, y)) - 20) / 60) * (H - m.a - m.b);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "serie-datos", role: "img", "aria-label": "Posesión por minuto" });
  for (const y of [20, 35, 50, 65, 80]) {
    svg.append(s("line", { x1: m.i, x2: W - m.d, y1: Y(y), y2: Y(y), class: y === 50 ? "eje medio" : "eje" }));
    svg.append(s("text", { x: m.i - 8, y: Y(y) + 4, "text-anchor": "end", class: "eje-txt" }, `${y}%`));
  }
  for (const x of [0, 15, 30, 45, 60, 75, 90]) svg.append(s("text", { x: X(x), y: H - 8, "text-anchor": "middle", class: "eje-txt" }, `${x}'`));
  for (const [datos, color, eq] of [[a, COLOR_A, A], [b, COLOR_B, B]]) {
    if (!datos.length) continue;
    svg.append(s("path", { d: datos.map((q, i) => `${i ? "L" : "M"}${X(q.m).toFixed(1)},${Y(q.v).toFixed(1)}`).join(" "), fill: "none", stroke: color, "stroke-width": 2.4 }));
    for (const q of datos) svg.append(s("circle", { cx: X(q.m), cy: Y(q.v), r: 2.6, fill: color }));
    const u = datos.at(-1);
    svg.append(s("text", { x: X(u.m) + 8, y: Y(u.v) + 4, class: "etq-serie", fill: color }, `${eq} ${u.v.toFixed(0)}%`));
  }
  const ua = a.at(-1), ub = b.at(-1), muestras = a.reduce((n, q) => n + (q.n || 0), 0);
  const regiones = au.status === 200 ? au.json.items.slice(0, 8) : [];
  const maxAud = Math.max(1, ...regiones.map((x) => x.pico));
  cuerpo.replaceChildren(
    h("div", { class: "vol-titulo" }, `Posesión por minuto · cada punto resume ~60 mediciones (${miles(muestras)} puntos de ${A} hasta ahora)`), svg,
    h("div", { class: "fila-datos" },
      h("div", { class: "kpi" }, h("b", {}, `${ua?.pases ?? "—"} / ${ub?.pases ?? "—"}`), h("span", {}, `pases ${A} / ${B}`)),
      h("div", { class: "kpi" }, h("b", {}, `${ua?.tiros ?? "—"} / ${ub?.tiros ?? "—"}`), h("span", {}, `tiros ${A} / ${B}`)),
      regiones.length ? h("div", { class: "audiencia-datos" }, h("span", { class: "vol-titulo" }, "Personas conectadas por región (pico)"),
        regiones.map((x) => h("div", { class: "barra-region" }, h("span", {}, x.region.replace("_", " ").toLowerCase()),
          h("i", { style: `width:${(x.pico / maxAud) * 100}%` }), h("b", {}, `${(x.pico / 1e6).toFixed(2)} M`)))) : null));
}

// --- Redis: claves con su valor y su vencimiento ---
async function pintarRedis(cuerpo, p, st) {
  const hinchas = st?.volumen?.hinchas_recientes || [];
  const [cache, ...sesiones] = await Promise.all([leer(`/partidos/${p.codigo}/cache`), ...hinchas.slice(0, 4).map((u) => leer(`/sesiones/${u}`))]);
  let valor = null;
  if (cache.status === 200) { try { valor = JSON.parse(cache.json.contenido); } catch { valor = null; } }
  const fila = (clave, tipo, contenido, vence) => h("div", { class: "kv" },
    h("div", { class: "kv-clave" }, h("span", { class: "kv-tipo" }, tipo), h("code", {}, clave)),
    h("div", { class: "kv-valor" }, contenido), h("div", { class: "kv-ttl" }, vence));
  const filas = [];
  filas.push(fila(`fixture2030:cache:partido:${p.codigo}`, "texto",
    valor ? h("span", {}, h("b", { class: "marcador-kv" }, `${valor.equipo_a} ${valor.goles_a} - ${valor.goles_b} ${valor.equipo_b}`), ` · ${valor.estado} · minuto ${valor.minuto}`)
      : h("span", { class: "datos-vacio" }, "no está: venció o todavía no se cargó"),
    valor ? `⏱ actualizada ${valor.actualizado} · dura 60 s` : "—"));
  sesiones.forEach((r, i) => {
    if (r.status !== 200) return;
    const x = r.json;
    filas.push(fila(`fixture2030:sesion:${hinchas[i]}`, "hash",
      h("span", { class: "campos" }, ["rol", "estado", "paginas_vistas", "ultimo_acceso"].map((k) => h("span", { class: "campo" }, h("small", {}, k), String(x[k] ?? "—")))),
      `⏱ vence en ${Math.floor((x.segundos_restantes || 0) / 60)}:${String((x.segundos_restantes || 0) % 60).padStart(2, "0")}`));
  });
  cuerpo.replaceChildren(h("div", { class: "kv-lista" },
    h("div", { class: "kv kv-cab" }, h("div", {}, "clave"), h("div", {}, "valor"), h("div", {}, "vencimiento")), filas),
    h("p", { class: "explica", style: "margin-top:.6rem" }, `${miles(st?.volumen?.sesiones)} hinchas tienen sesión en este momento; se muestran los últimos que comentaron.`));
}

// --- IRIS: el objeto partido con sus partes ---
async function pintarIris(cuerpo, p) {
  const r = await leer(`/partidos/${p.codigo}/entidad-compleja`);
  if (r.status !== 200) return cuerpo.replaceChildren(sinDatos());
  const o = r.json;
  const estados = ["Pendiente", "EnJuego", "Finalizado"];
  const attr = (k, v) => h("div", { class: "attr" }, h("span", {}, k), h("b", {}, v));
  cuerpo.replaceChildren(
    h("div", { class: "maquina" }, estados.map((e, i) => [i ? h("span", { class: "flecha" }, "→") : null,
      h("span", { class: "est" + (o.estado === e ? " actual" : estados.indexOf(o.estado) > i ? " pasado" : "") }, e === "EnJuego" ? "En juego" : e)])),
    h("div", { class: "objetos" },
      h("div", { class: "objeto principal" }, h("div", { class: "obj-cab" }, "Partido"),
        attr("código", o.codigo), attr("sede", o.sede), attr("local", o.local), attr("visitante", o.visitante), attr("estado", o.estado),
        attr("eventos", `${o.eventos.length} (hijos)`)),
      h("div", { class: "rel-obj" }, h("span", {}, "dirigido por"), h("i")),
      h("div", { class: "objeto" }, h("div", { class: "obj-cab" }, "Árbitro"), attr("nombre", o.arbitro || "—"), attr("rol", "Principal"))),
    h("div", { class: "vol-titulo", style: "margin-top:.8rem" }, `Eventos: objetos hijos del partido (se guardan adentro de él) · ${o.eventos.length}`),
    o.eventos.length ? h("div", { class: "hijos" }, o.eventos.map((e) => h("div", { class: "objeto hijo" },
      h("div", { class: "obj-cab" }, `${ICONO[e.tipo] || ""} ${e.tipo === "Sustitucion" ? "Cambio" : e.tipo}`), attr("minuto", `${e.minuto}'`), attr("jugador", e.jugador))))
      : sinDatos("Todavía no hay eventos."));
}

// --- MongoDB: documentos ---
async function pintarMongo(cuerpo, p, st, ctx) {
  const A = p.local, B = p.visitante;
  const [ea, eb, ev] = await Promise.all([leer(`/equipos/${A}`), leer(`/equipos/${B}`), leer(`/partidos/${p.codigo}/eventos?limite=100`)]);
  if (ea.status !== 200) return cuerpo.replaceChildren(sinDatos("MongoDB no respondió."));
  const goleadores = [...new Set((ev.status === 200 ? ev.json.items : []).filter((e) => e.tipo === "Gol").map((e) => e.jugador_codigo))];
  if (!goleadores.length) {
    if (!ctx.estado.ejemplo) {
      const pl = await leer(`/equipos/${A}/jugadores?posicion=Delantero&tamanio_pagina=1`);
      ctx.estado.ejemplo = pl.status === 200 && pl.json.items[0] ? pl.json.items[0]._id : null;
    }
    if (ctx.estado.ejemplo) goleadores.push(ctx.estado.ejemplo);
  }
  const jugadores = await Promise.all(goleadores.slice(0, 2).map((c) => leer(`/jugadores/${c}`)));
  const doc = (titulo, obj) => h("div", { class: "documento" }, h("div", { class: "doc-cab" }, titulo), h("pre", { class: "doc-json" }, json(obj, 0)));
  const json = (v, nivel) => {
    const sangria = "  ".repeat(nivel);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return ["{\n", ...Object.entries(v).flatMap(([k, x], i, arr) => [sangria + "  ", h("span", { class: "j-clave" }, k), ": ",
        json(x, nivel + 1), i < arr.length - 1 ? ",\n" : "\n"]), sangria + "}"];
    }
    return h("span", { class: typeof v === "number" ? "j-num" : "j-txt" }, typeof v === "string" ? `"${v}"` : String(v));
  };
  const equipo = (r) => r.status === 200 ? { _id: r.json._id, nombre: r.json.nombre, confederacion: r.json.confederacion, ranking_fifa: r.json.ranking_fifa,
    sede_mundial: r.json.sede_mundial } : null;
  cuerpo.replaceChildren(
    h("div", { class: "vol-titulo" }, "Colección equipos"),
    h("div", { class: "documentos" }, [ea, eb].map(equipo).filter(Boolean).map((d) => doc(`equipos · ${d._id}`, d))),
    h("div", { class: "vol-titulo", style: "margin-top:.7rem" },
      st?.fase === "finalizado" ? "Colección jugadores · goleadores, con las estadísticas ya sumadas" : "Colección jugadores · las estadísticas se suman cuando termina el partido"),
    h("div", { class: "documentos" }, jugadores.filter((r) => r.status === 200).map((r) => {
      const j = r.json;
      return doc(`jugadores · ${j._id}`, { _id: j._id, equipo_id: j.equipo_id, nombre: j.nombre, apellido: j.apellido, dorsal: j.dorsal,
        posicion: j.posicion, estadisticas: j.estadisticas });
    })));
}
