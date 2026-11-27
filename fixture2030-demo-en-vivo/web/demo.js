/* Pantalla "Demo": todo lo que hay que mostrar en 2-3 minutos, en una sola pantalla y sin tecnicismos.
 *   arriba   el partido que se simula, un boton para arrancarlo y el volumen (comentarios por segundo)
 *   medio    las seis bases: que guarda cada una, cuanto escribe, que endpoint usa y lo que la API lee de vuelta
 *   abajo    salud y metricas del sistema (Prometheus) y los endpoints que se usaron en la simulacion
 * Es la unica pantalla de la pagina. Usa las utilidades de comun.js. */
"use strict";

const DEMO_BASES = [
  { b: "cassandra", titulo: "Comentarios de los hinchas", sub: "Hinchas de LATAM, cientos por segundo en un gol" },
  { b: "influxdb", titulo: "Estadísticas segundo a segundo", sub: "Posesión, pases, tiros y audiencia por región" },
  { b: "redis", titulo: "Marcador en vivo y sesiones", sub: "Caché del resultado y una sesión por hincha" },
  { b: "neo4j", titulo: "Jugadas del partido", sub: "Goles, tarjetas y cambios, conectados al jugador" },
  { b: "iris", titulo: "Estado oficial del partido", sub: "Pendiente → En juego → Finalizado" },
  { b: "mongodb", titulo: "Equipos y jugadores", sub: "Planteles; al final suma goles y tarjetas" },
];
const DURACIONES = [["0.5", "⏱ 50 s"], ["0.75", "⏱ 75 s"], ["1", "⏱ 1:40"]];

// "POST /carga/partidos/F2030-101/eventos/EVT-F2030-101-03?x=1   (…)" -> "POST /carga/partidos/{codigo}/eventos/{evento_codigo}"
function rutaPlantilla(detalle) {
  const linea = (detalle || "").split("\n")[0].split("   ")[0].split("?")[0].trim();
  return linea.replace(/EVT-F2030-\d{3}-\d+/g, "{evento_codigo}").replace(/F2030-\d{3}/g, "{codigo}")
    .replace(/\/sesiones\/(?!actividad|borrar)[^/\s]+/, "/sesiones/{usuario_id}").replace(/\/equipos\/[A-Z]{3}/, "/equipos/{codigo}");
}

function renderDemo() {
  const sec = h("section", { class: "seccion demo" }, h("p", { class: "explica" }, "Cargando…"));
  (async () => {
    const r = await pedir("/control/sim/fixture");
    if (r.status !== 200) {
      sec.replaceChildren(h("div", { class: "aviso-caja" }, h("b", {}, "El simulador no responde. "),
        r.status === 0 ? "No responde servidor.py." : (r.json?.detalle || r.json?.mensaje || `status ${r.status}`)));
      return;
    }
    armarDemo(sec, r.json.filter((p) => !p.laboratorio));
  })();
  return sec;
}

function armarDemo(sec, partidos) {
  const estado = { ultimo: 0, st: null, p: null, previos: null, tasas: {}, inicio: null, ultimoPorBase: {} };

  // --- Arriba: partido, boton y volumen ---
  const selPartido = h("select", { class: "selector", "aria-label": "Partido a simular" },
    partidos.map((p) => h("option", { value: p.codigo }, `${p.local_nombre} vs ${p.visitante_nombre} · Grupo ${p.grupo}`)));
  const selDur = h("select", { class: "selector", title: "Cuánto dura el partido simulado" },
    DURACIONES.map(([v, t]) => h("option", { value: v, selected: v === "0.75" ? true : null }, t)));
  const boton = h("button", { class: "boton exito boton-grande" }, "▶ Simular partido");
  const ayuda = h("span", { class: "explica", style: "margin:0" });
  const nombreA = h("b", {}), nombreB = h("b", {}), golesA = h("b", {}, "0"), golesB = h("b", {}, "0");
  const minuto = h("span", { class: "tb-minuto" }, "Previa");
  const chipEstado = h("span", { class: "estado-partido oculto" }, "");
  const tasa = h("b", {}, "0"), tasaSub = h("span", {}), totales = h("span", {});
  const relleno = h("div", { class: "pg-relleno" });

  const cabecera = h("div", { class: "demo-cabecera" },
    h("div", { class: "demo-control" }, selPartido, h("div", { class: "fila" }, selDur, boton), ayuda),
    h("div", { class: "demo-marcador" },
      h("div", { class: "demo-eq" }, nombreA), h("div", { class: "demo-goles" }, golesA, h("span", {}, "–"), golesB), h("div", { class: "demo-eq" }, nombreB),
      h("div", { class: "demo-minuto" }, minuto, " ", chipEstado), h("div", { class: "progreso demo-progreso" }, relleno)),
    h("div", { class: "demo-volumen" }, h("span", { class: "vol-titulo" }, "Comentarios por segundo"), tasa, tasaSub, totales));

  // --- Medio: las seis bases ---
  const tarjetas = {};
  const grilla = h("div", { class: "demo-bases" }, DEMO_BASES.map(({ b, titulo, sub }) => {
    const t = { filas: h("b", {}, "0"), porSeg: h("span", { class: "demo-porseg" }, ""), ahora: h("code", {}, "—"),
      punto: h("i", { class: "demo-punto" }), lee: h("div", { class: "demo-lee" }, "Esperando la simulación…"),
      metrica: h("div", { class: "demo-metrica" }, "Prometheus: —") };
    t.el = h("article", { class: "demo-base", style: `--base:${BASES[b].color}` },
      h("div", { class: "demo-base-cab" }, etiquetaBase(b), h("span", { class: "cab-der" },
        h("button", { class: "boton-ver", onclick: () => abrirDatos(b, contextoDatos), title: "Ver lo que guardó esta base" }, "Ver datos"), t.punto)),
      h("h3", {}, titulo), h("p", { class: "demo-sub" }, sub),
      h("div", { class: "demo-cifra" }, t.filas, h("span", {}, " filas escritas"), t.porSeg),
      h("div", { class: "demo-ahora" }, h("span", {}, "Endpoint: "), t.ahora), t.lee, t.metrica);
    tarjetas[b] = t;
    return t.el;
  }));

  // --- Abajo: salud/metricas y endpoints ---
  const salud = h("div", { class: "demo-panel" }, h("h3", {}, "Salud y métricas del sistema"), h("p", { class: "explica" }, "Consultando Prometheus…"));
  const endpoints = h("div", { class: "demo-panel" }, h("h3", {}, "Endpoints usados en la simulación"), h("p", { class: "explica" }, "Aparecen cuando arranca el partido."));

  sec.replaceChildren(cabecera, grilla, h("div", { class: "demo-abajo" }, salud, endpoints));

  const elegido = () => partidos.find((p) => p.codigo === selPartido.value);
  // Para la ventana "Ver datos": el partido en pantalla y el ultimo estado del simulador.
  const contextoDatos = () => ({ partido: estado.st?.partido || elegido(), st: estado.st });
  const pintarNombres = () => {
    const p = estado.st?.partido || elegido();
    nombreA.textContent = p.local_nombre; nombreB.textContent = p.visitante_nombre;
  };
  selPartido.onchange = () => { pintarNombres(); pintarBoton(); };

  // Primer partido sin jugar como sugerencia.
  (async () => {
    for (const p of partidos) {
      const i = await leer(`/partidos/${p.codigo}/entidad-compleja`);
      if (i.status === 404) { selPartido.value = p.codigo; break; }
    }
    pintarNombres(); pintarBoton();
  })();

  async function accion(ruta) {
    const r = await pedir("/control/sim/" + ruta, "POST");
    if (r.status === 401) { await actualizarAdmin(); return false; }
    if (!r.json?.ok) { ayuda.textContent = r.json?.mensaje || "No se pudo."; return false; }
    return true;
  }
  async function esperarLibre() {
    for (let i = 0; i < 80; i++) {
      const r = await pedir("/control/sim/estado?desde=999999999");
      if (r.status === 200 && !r.json.ocupado) return;
      await esperar(500);
    }
  }
  boton.onclick = async () => {
    if (!ADMIN) { abrirLogin(); return; }
    const p = elegido();
    boton.disabled = true;
    ayuda.textContent = "";
    const iris = await leer(`/partidos/${p.codigo}/entidad-compleja`);
    if (iris.status === 200) {  // ya se jugo: se deja como antes y se vuelve a jugar
      ayuda.textContent = "Reiniciando el partido…";
      if (!(await accion(`reiniciar/${p.codigo}`))) { boton.disabled = false; return; }
      await esperarLibre();
    }
    await accion(`velocidad?s=${selDur.value}`);
    await accion("intensidad?x=1");
    estado.inicio = Date.now();
    estado.ultimo = 0;
    if (await accion(`jugar/${p.codigo}`)) ayuda.textContent = "";
    boton.disabled = false;
  };
  function pintarBoton() {
    const st = estado.st;
    const corriendo = st && st.ocupado;
    boton.disabled = Boolean(corriendo);
    boton.textContent = !ADMIN ? "Entrar como admin" : corriendo ? "Simulando…" : "▶ Simular partido";
    selPartido.disabled = selDur.disabled = Boolean(corriendo);
  }

  // --- Estado del simulador (cada 0,7 s): marcador, volumen, filas por base y ultimo endpoint ---
  async function sondear() {
    const r = await pedir(`/control/sim/estado?desde=${estado.ultimo}`);
    if (r.status !== 200) return;
    const st = r.json;
    estado.ultimo = st.ultimo;
    const p = elegido();
    estado.st = st.partido && (st.partido.codigo === p?.codigo || st.ocupado) ? st : null;
    if (st.ocupado && st.partido && st.partido.codigo !== selPartido.value) selPartido.value = st.partido.codigo;
    pintarBoton();
    if (!estado.st) return;
    pintarNombres();
    golesA.textContent = st.marcador[st.partido.local] ?? 0;
    golesB.textContent = st.marcador[st.partido.visitante] ?? 0;
    const fase = st.fase;
    minuto.textContent = fase === "jugando" ? minutoTexto(st.minuto) : { entretiempo: "Entretiempo", finalizado: "Final", sembrando: "Preparando…",
      sembrado: "Previa", reiniciando: "Reiniciando…" }[fase] || "Previa";
    minuto.className = "tb-minuto" + (fase === "jugando" ? " corriendo" : "");
    relleno.style.width = `${Math.min(100, (st.minuto / (st.fin || 90)) * 100)}%`;

    const v = st.volumen;
    tasa.textContent = miles(fase === "jugando" || fase === "entretiempo" ? v.logrado_s : 0);
    tasa.className = v.logrado_s >= 0.95 * v.objetivo_s ? "" : "corto";
    tasaSub.textContent = `pico ${miles(v.pico_logrado_s)}/s · objetivo de un gol: ~300/s`;
    totales.textContent = `${miles(v.comentarios)} comentarios de ${miles(v.sesiones)} hinchas`;

    // Filas por base y por segundo (con lo que avanzo el contador desde la vuelta anterior).
    const ahora = Date.now();
    for (const { b } of DEMO_BASES) {
      const t = tarjetas[b], n = st.contadores[b] || 0;
      t.filas.textContent = miles(n);
      if (estado.previos) {
        const dt = (ahora - estado.previos.t) / 1000, dn = n - (estado.previos.c[b] || 0);
        const r1 = dt > 0 ? Math.max(0, dn / dt) : 0;
        estado.tasas[b] = 0.6 * (estado.tasas[b] || 0) + 0.4 * r1;
        t.porSeg.textContent = fase === "jugando" || fase === "entretiempo" ? ` · ${miles(Math.round(estado.tasas[b]))}/s` : "";
      }
    }
    estado.previos = { t: ahora, c: { ...st.contadores } };
    for (const e of st.log) {
      if (!tarjetas[e.base] || e.via === "lectura") continue;
      const t = tarjetas[e.base];
      t.ahora.textContent = rutaPlantilla(e.detalle);
      t.punto.className = "demo-punto " + (e.ok ? "ok" : "mal");
      t.punto.title = e.ok ? `${e.status || ""} · ${fmtMs(e.ms)}` : e.error;
      t.el.classList.remove("latido"); void t.el.offsetWidth; t.el.classList.add("latido");
    }
  }

  // --- Lo que la API lee de vuelta, una linea por base (cada 2,5 s) ---
  async function leerBases() {
    const st = estado.st;
    if (!st) return;
    const p = st.partido, A = p.local, B = p.visitante;
    const hasta = st.instante ? new Date(Date.parse(st.instante) + 60000).toISOString().slice(0, 19) + "Z" : null;
    const bloques = Object.keys(st.bloques || {}).sort();
    const bloque = bloques.at(-1);
    const [ev, ir_, cache, eqA, eqB, com, pos, aud] = await Promise.all([
      leer(`/partidos/${p.codigo}/eventos?limite=100`), leer(`/partidos/${p.codigo}/entidad-compleja`), leer(`/partidos/${p.codigo}/cache`),
      leer(`/equipos/${A}`), leer(`/equipos/${B}`),
      bloque ? leer(`/partidos/${p.codigo}/comentarios?bloque_horario=${bloque}&limite=1`) : null,
      hasta ? leer(`/partidos/${p.codigo}/estadisticas/agregacion?equipo_id=${A}&desde=${p.kickoff_utc}&hasta=${hasta}&campo=posesion_pct&funcion=avg`) : null,
      hasta ? leer(`/partidos/${p.codigo}/audiencia?desde=${p.kickoff_utc}&hasta=${hasta}`) : null]);
    const lee = (b, ok, ...texto) => tarjetas[b].lee.replaceChildren(h("span", { class: ok ? "lee-ok" : "lee-mal" }, ok ? "✓ La API lo lee: " : "✗ "), ...texto);

    if (com?.status === 200 && com.json.items[0]) {
      const c = com.json.items[0];
      lee("cassandra", true, `«${c.contenido}» — ${c.usuario_nombre} (${paisDe(c.usuario_id)})`);
    } else if (com) lee("cassandra", com.status === 200, com.status === 200 ? "todavía no hay comentarios" : `error ${com.status}`);
    if (pos?.status === 200 && aud?.status === 200) {
      const sur = aud.json.items.find((x) => x.region === "AMERICA_SUR");
      lee("influxdb", true, `posesión de ${A} ${pos.json.valor != null ? pos.json.valor.toFixed(0) + "%" : "—"}`,
        sur ? ` · ${(sur.pico / 1e6).toFixed(1)} M conectados en América del Sur` : "");
    }
    let c = null;
    if (cache.status === 200) { try { c = JSON.parse(cache.json.contenido); } catch { c = null; } }
    lee("redis", cache.status === 200 || cache.status === 404, c ? `marcador ${c.goles_a}-${c.goles_b} en caché (${c.minuto}')` : "caché vencida (dura 60 s)",
      ` · ${miles(st.volumen.sesiones)} sesiones`);
    if (ev.status === 200) {
      const ult = [...ev.json.items].sort((x, y) => y.minuto - x.minuto)[0];
      lee("neo4j", true, `${ev.json.items.length} jugadas`, ult ? ` · última: ${minutoTexto(ult.minuto)} ${ICONO[ult.tipo] || ""} ${ult.jugador_apellido}` : "");
    } else lee("neo4j", ev.status === 404, ev.status === 404 ? "el partido todavía no está cargado" : `error ${ev.status}`);
    if (ir_.status === 200) {
      lee("iris", true, `estado ${ir_.json.estado} · ${ir_.json.eventos.length} eventos en el objeto`);
      chipEstado.className = "estado-partido " + ir_.json.estado; chipEstado.textContent = `IRIS: ${ir_.json.estado}`;
    } else lee("iris", ir_.status === 404, ir_.status === 404 ? "el partido todavía no está cargado" : `error ${ir_.status}`);
    if (eqA.status === 200 && eqB.status === 200) {
      lee("mongodb", true, st.fase === "finalizado" ? "goles y tarjetas ya sumados a los jugadores · " : "",
        `ranking FIFA: ${A} #${eqA.json.ranking_fifa} · ${B} #${eqB.json.ranking_fifa}`);
    }
  }

  // --- Salud y metricas (Prometheus, cada 5 s) y endpoints usados en la simulacion ---
  async function leerPrometheus() {
    const seg = estado.inicio ? Math.max(30, Math.round((Date.now() - estado.inicio) / 1000) + 20) : 300;
    const v = (res, etiqueta) => Object.fromEntries(res.map((x) => [etiqueta ? x.metric[etiqueta] : "total", Number(x.value[1])]));
    let arriba, ops, p95, errores, req, err5, p95api, usados;
    try {
      [arriba, ops, p95, errores, req, err5, p95api, usados] = await Promise.all([
        promql("database_up"),
        promql("sum by (database) (rate(database_operations_total[1m]))"),
        promql("histogram_quantile(0.95, sum by (le, database) (rate(database_query_duration_seconds_bucket[1m])))"),
        promql(`sum by (database) (increase(database_errors_total[${seg}s]))`),
        promql("sum(rate(api_http_requests_total[1m]))"),
        promql(`sum(increase(api_http_requests_total{clase="5xx"}[${seg}s]))`),
        promql("histogram_quantile(0.95, sum by (le) (rate(api_latency_seconds_bucket[1m])))"),
        promql(`sum by (metodo, ruta, clase) (increase(api_http_requests_total[${seg}s])) > 0`),
      ]);
    } catch {
      salud.replaceChildren(h("h3", {}, "Salud y métricas del sistema"),
        h("p", { class: "aviso-caja" }, "Prometheus no responde. Levantarlo con monitoreo/iniciar_monitoreo_demo.sh (ver Preparación)."));
      return;
    }
    const up = v(arriba, "database"), o = v(ops, "database"), lat = v(p95, "database"), e = v(errores, "database");
    const totalErrores = Object.values(e).reduce((a, b) => a + b, 0) + (Number(err5[0]?.value[1]) || 0);
    const todasArriba = DEMO_BASES.every(({ b }) => up[b] === 1);
    salud.replaceChildren(h("h3", {}, "Salud y métricas del sistema ", h("small", {}, "· Prometheus")),
      h("div", { class: "demo-kpis" },
        h("div", { class: todasArriba ? "kpi ok" : "kpi mal" }, h("b", {}, `${DEMO_BASES.filter(({ b }) => up[b] === 1).length}/6`), h("span", {}, "bases arriba")),
        h("div", { class: "kpi" }, h("b", {}, miles(Math.round(Number(req[0]?.value[1]) || 0))), h("span", {}, "requests/s a la API")),
        h("div", { class: "kpi" }, h("b", {}, p95api[0] && !isNaN(Number(p95api[0].value[1])) ? `${Math.round(Number(p95api[0].value[1]) * 1000)} ms` : "—"), h("span", {}, "p95 de la API")),
        h("div", { class: totalErrores > 0.5 ? "kpi mal" : "kpi ok" }, h("b", {}, miles(Math.round(totalErrores))), h("span", {}, "errores"))),
      h("p", { class: "explica", style: "margin:.3rem 0 0" }, "Lo mide la propia API y lo junta Prometheus cada 15 s (el mismo dato que el tablero de ",
        h("a", { href: `${CONFIG.grafana}/d/fixture2030/fixture2030?orgId=1&refresh=10s`, target: "_blank", rel: "noopener" }, "Grafana"), ")."));
    for (const { b } of DEMO_BASES) {
      tarjetas[b].metrica.replaceChildren(h("span", { class: "demo-punto " + (up[b] === 1 ? "ok" : "mal") }), " Prometheus: ",
        h("b", {}, `${(o[b] || 0).toFixed(1)} llamadas/s`), ` · p95 ${lat[b] != null && !isNaN(lat[b]) ? (lat[b] * 1000).toFixed(0) + " ms" : "—"}`,
        ` · ${miles(Math.round(e[b] || 0))} errores`);
    }

    const desc = PARA_QUE;
    const juntos = {};
    for (const x of usados) {
      // Sin la limpieza que hace la siembra antes de cargar (DELETE y /borrar): no es parte del partido.
      if (x.metric.ruta === "sin_ruta" || x.metric.metodo === "DELETE" || x.metric.ruta.endsWith("/borrar")) continue;
      const k = `${x.metric.metodo} ${x.metric.ruta}`;
      juntos[k] ||= { m: x.metric.metodo, r: x.metric.ruta, n: 0, errores: 0 };
      juntos[k].n += Number(x.value[1]);
      if (x.metric.clase === "5xx") juntos[k].errores += Number(x.value[1]);
    }
    const filas = Object.values(juntos).sort((a, b2) => b2.n - a.n).slice(0, 8);
    endpoints.replaceChildren(h("h3", {}, "Endpoints usados ", h("small", {}, estado.inicio ? "· desde que arrancó la simulación" : "· últimos 5 minutos")),
      filas.length ? h("table", { class: "datos demo-tabla" },
        h("thead", {}, h("tr", {}, h("th", {}, "Endpoint"), h("th", {}, "Para qué"), h("th", { class: "num" }, "llamadas"))),
        h("tbody", {}, filas.map((x) => h("tr", {},
          h("td", {}, h("span", { class: "metodo " + x.m }, x.m), " ", h("code", {}, x.r.replace("/partidos/{codigo}", "/partidos/{c}")), x.errores ? h("span", { class: "nota-falta" }, ` ${Math.round(x.errores)} errores`) : null),
          h("td", { class: "demo-para" }, desc[`${x.m} ${x.r}`] || ""),
          h("td", { class: "num" }, miles(Math.round(x.n)))))))
        : h("p", { class: "explica" }, "Todavía no hay llamadas en la ventana (Prometheus las toma cada 15 s)."));
  }

  mientrasVisible(sec, sondear, 700);
  mientrasVisible(sec, leerBases, 2500);
  mientrasVisible(sec, leerPrometheus, 5000);
}

// --- Arranque: la pagina es solo esta pantalla ---
function mostrarDemo() {
  document.querySelector("#principal").replaceChildren(renderDemo());
}
alCambiarAdmin = mostrarDemo;
mostrarDemo();
actualizarAdmin();
setInterval(actualizarAdmin, 60000);
