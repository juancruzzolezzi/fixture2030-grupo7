/* Fixture 2030 y simulador de partidos (demo en vivo, Grupo 7).
 * El fixture lee cada partido por la API: el estado de IRIS y los goles de Neo4j.
 * La vista "en vivo" muestra, por base, lo que el simulador escribe (registro de servidor.py)
 * y lo que la API devuelve de esa misma base unos segundos despues.
 * Se carga antes que app.js: usa sus utilidades (h, llamar, BASES...) recien cuando se las llama.
 * Igual que en app.js, nada de innerHTML con datos: todo pasa por textContent. */
"use strict";

let ADMIN = null; // {usuario, segundos_restantes} mientras haya sesion de admin (vive en Redis)
const SIM_INFO = { disponible: true, configurado: true, usuario: "admin", detalle: null };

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

// GET a la API para las lecturas que se repiten: servidor.py devuelve 200 y el status real en X-Demo-Status
// (un 404 esperado, como un partido sin sembrar o la cache vencida, no ensucia la consola del navegador).
async function leer(ruta) {
  const inicio = performance.now();
  let resp;
  try {
    resp = await fetch("/api" + ruta, { headers: { "X-Demo-Envolver": "1" } });
  } catch {
    return { status: 0, ms: null, json: { error: { tipo: "sin_servidor", mensaje: "No responde servidor.py" } } };
  }
  const texto = await resp.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { json = texto; }
  const ms = parseFloat(resp.headers.get("X-Demo-Ms"));
  return { status: Number(resp.headers.get("X-Demo-Status")) || resp.status, ms: isNaN(ms) ? performance.now() - inicio : ms,
    requestId: resp.headers.get("X-Request-Id"), json, metodo: "GET", ruta };
}

// Repite fn cada ms mientras el nodo siga en pantalla (se corta al cambiar de seccion).
function mientrasVisible(nodo, fn, ms) {
  let activo = true;
  limpiezas.push(() => { activo = false; });
  const vuelta = async () => {
    if (!activo) return;
    if (!document.body.contains(nodo)) { activo = false; return; }
    try { await fn(); } catch (e) { console.warn(e); }
    if (activo) setTimeout(vuelta, ms);
  };
  setTimeout(vuelta, 0);
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const fechaLarga = (f) => { const d = new Date(f + "T12:00:00Z"); return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} de junio`; };
const minutoTexto = (m) => (m > 90 ? `90+${m - 90}'` : `${m}'`);
const ICONO = { Gol: "⚽", Amarilla: "🟨", Roja: "🟥", Sustitucion: "🔁" };
const miles = (n) => Number(n || 0).toLocaleString("es-AR");
const paisDe = (usuarioId) => (usuarioId || "").split("-")[1]?.toUpperCase() || "";
const REGIONES_LATAM = new Set(["AMERICA_SUR", "AMERICA_CENTRAL", "AMERICA_NORTE", "CARIBE"]);
const equipoDe = (codigoJugador) => (codigoJugador || "").split("-")[0];
function golesDesdeEventos(items, A, B) {
  const g = { [A]: 0, [B]: 0 };
  for (const e of items || []) if (e.tipo === "Gol" && equipoDe(e.jugador_codigo) in g) g[equipoDe(e.jugador_codigo)] += 1;
  return g;
}

// --- Sesion de admin --------------------------------------------------------------

let relojAdmin = null;
let adminPintado = false; // para volver a dibujar la seccion si cambia (al cargar la pagina llega despues del primer dibujo)
async function actualizarAdmin() {
  const r = await pedir("/control/admin/yo");
  SIM_INFO.disponible = r.status === 200;
  SIM_INFO.detalle = r.json?.detalle || r.json?.mensaje || null;
  ADMIN = r.status === 200 ? r.json.admin : null;
  if (r.status === 200) { SIM_INFO.configurado = r.json.configurado; SIM_INFO.usuario = r.json.usuario; }
  pintarAdmin();
  const ahora = Boolean(ADMIN);
  if (adminPintado !== ahora && typeof ir === "function" && (actual === "fixture" || actual.startsWith("vivo/"))) ir(actual);
  adminPintado = ahora;
}
function pintarAdmin() {
  const zona = document.querySelector("#zona-admin");
  if (!zona) return;
  clearInterval(relojAdmin);
  if (!ADMIN) {
    zona.replaceChildren(h("button", { class: "boton-chico", onclick: abrirLogin, disabled: !SIM_INFO.disponible,
      title: SIM_INFO.disponible ? "Habilita el simulador de partidos" : "Simulador no disponible: " + SIM_INFO.detalle }, "Entrar como admin"));
    return;
  }
  let resto = ADMIN.segundos_restantes || 0;
  const reloj = h("span", { class: "mono" });
  const tic = () => { reloj.textContent = `${String(Math.floor(resto / 60)).padStart(2, "0")}:${String(resto % 60).padStart(2, "0")}`; resto = Math.max(0, resto - 1); };
  tic();
  relojAdmin = setInterval(tic, 1000);
  zona.replaceChildren(
    h("span", { class: "chip-admin", title: `Sesión en Redis: Hash fixture2030:sesion:${ADMIN.usuario}. Vence a los 30 min y cada acción la renueva.` },
      h("i"), ADMIN.usuario === "admin" ? "admin · " : `${ADMIN.usuario} (admin) · `, reloj),
    h("button", { class: "boton-chico", onclick: salirAdmin }, "Salir"));
}
function abrirLogin() {
  const error = h("p", { class: "error-login" }, SIM_INFO.configurado ? "" : "Falta DEMO_ADMIN_CLAVE en fixture2030-demo-en-vivo/.env (ver .env.example).");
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
      if (r.json?.ok) { dlg.close(); await actualizarAdmin(); ir(actual); return; }
      error.textContent = r.json?.mensaje || "No se pudo entrar.";
      clave.select();
    },
  },
  h("h3", {}, "Entrar como admin"),
  h("p", { class: "explica" }, "La sesión se guarda en Redis, con el mismo modelo que las de los hinchas: un Hash ",
    h("code", {}, "fixture2030:sesion:<usuario>"), " que vence a los 30 minutos. Solo habilita el simulador de partidos."),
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
  ir(actual);
}

function avisoSimulador(r) {
  return h("div", { class: "aviso-caja" }, h("b", {}, "El simulador no está disponible. "),
    r.status === 0 ? "No responde servidor.py." : (r.json?.detalle || r.json?.mensaje || `status ${r.status}`), h("br"),
    "Revisar la consola donde corre ", h("code", {}, "py servidor.py"), ".");
}

// --- Fixture ------------------------------------------------------------------------

function renderFixture() {
  const grilla = h("div", { class: "fixture" });
  const posiciones = h("aside", { class: "posiciones" });
  const aviso = h("div");
  const sec = h("section", { class: "seccion" },
    h("h1", {}, "Fixture 2030"),
    h("p", { class: "bajada" }, "Fase de grupos. Cada tarjeta se lee por la API: el ", h("b", {}, "estado"), " sale de IRIS (la máquina de estados) y los ",
      h("b", {}, "goles"), " de Neo4j (los eventos del partido). La tabla de posiciones se arma con esos mismos datos. ",
      ADMIN ? "Como admin podés simular cualquier partido F2030-1xx: se siembra y se juega minuto a minuto, escribiendo en las seis bases."
        : "Entrá como admin (arriba a la derecha) para simular un partido."),
    aviso, h("div", { class: "fixture-cuerpo" }, grilla, posiciones));

  (async () => {
    const r = await pedir("/control/sim/fixture");
    if (r.status !== 200) { aviso.replaceChildren(avisoSimulador(r)); return; }
    const tarjetas = [];
    let dia = null;
    for (const p of r.json) {
      const fecha = p.hora_local.slice(0, 10);
      if (fecha !== dia?.dataset.fecha) {
        dia = h("div", { class: "tarjetas", "data-fecha": fecha });
        grilla.append(h("h2", { class: "fecha-fixture" }, fechaLarga(fecha)), dia);
      }
      const t = tarjetaPartido(p);
      tarjetas.push(t);
      dia.append(t.el);
    }
    mientrasVisible(grilla, async () => { await refrescarFixture(tarjetas); pintarPosiciones(posiciones, tarjetas); }, 4000);
  })();
  return sec;
}

function tarjetaPartido(p) {
  const t = { p, estadoActual: null };
  t.estado = h("span", { class: "estado-partido" }, "…");
  t.golesA = h("b", {}, "–");
  t.golesB = h("b", {}, "–");
  t.acciones = h("div", { class: "tp-acciones" });
  const equipo = (cod, nombre) => h("div", { class: "tp-equipo" }, h("b", {}, cod), h("span", {}, nombre));
  t.el = h("article", {
    class: "tarjeta-partido" + (p.laboratorio ? " laboratorio" : ""), tabindex: 0, role: "link", "aria-label": `${p.local_nombre} vs ${p.visitante_nombre}`,
    onclick: (e) => { if (!e.target.closest("button")) location.hash = "vivo/" + p.codigo; },
    onkeydown: (e) => { if (e.key === "Enter" && e.target === t.el) location.hash = "vivo/" + p.codigo; },
  },
  h("div", { class: "tp-cab" }, h("span", {}, `Grupo ${p.grupo} · ${p.codigo}`), t.estado),
  h("div", { class: "tp-equipos" }, equipo(p.local, p.local_nombre), h("div", { class: "tp-marcador" }, t.golesA, h("span", {}, "–"), t.golesB),
    equipo(p.visitante, p.visitante_nombre)),
  h("div", { class: "tp-pie" }, `${p.hora_local.slice(11)} h · ${p.estadio}, ${p.ciudad}`),
  p.laboratorio ? h("div", { class: "tp-lab" }, "Partido de laboratorio del Hito 10: lo usan los flujos, no se simula.") : t.acciones);
  return t;
}

async function refrescarFixture(tarjetas) {
  const st = await pedir("/control/sim/estado?desde=999999999");
  const vivo = st.status === 200 && st.json.partido ? st.json : null;
  await Promise.all(tarjetas.map(async (t) => {
    const { p } = t;
    // Si IRIS no lo tiene (404: sin sembrar), Neo4j tampoco: no se pregunta (menos 404 en la consola).
    const iris = await leer(`/partidos/${p.codigo}/entidad-compleja`);
    const eventos = iris.status === 404 ? { status: 404 } : await leer(`/partidos/${p.codigo}/eventos?limite=100`);
    const simulando = vivo && vivo.partido.codigo === p.codigo && ["sembrando", "jugando", "entretiempo"].includes(vivo.fase);
    const estado = iris.status === 200 ? iris.json.estado : iris.status === 404 ? "Sin cargar" : "?";
    t.estado.className = "estado-partido " + (simulando ? "vivo" : estado.replace(" ", ""));
    t.estado.textContent = simulando ? (vivo.fase === "entretiempo" ? "ENTRETIEMPO" : vivo.fase === "sembrando" ? "SEMBRANDO" : `EN VIVO ${minutoTexto(vivo.minuto)}`) : estado;
    t.estado.title = iris.status === 200 ? "Estado del objeto Partido en IRIS" : iris.status === 404 ? "IRIS no tiene este partido (404): todavía no se sembró" : "IRIS no respondió";
    if (p.laboratorio) { t.golesA.textContent = t.golesB.textContent = "·"; }
    else if (eventos.status === 200) {
      const g = golesDesdeEventos(eventos.json.items, p.local, p.visitante);
      t.golesA.textContent = g[p.local]; t.golesB.textContent = g[p.visitante];
    } else { t.golesA.textContent = t.golesB.textContent = "–"; }
    t.el.classList.toggle("en-vivo", Boolean(simulando));
    // Para la tabla: solo cuenta lo que IRIS da por jugado (EnJuego = provisorio) y con los goles de Neo4j.
    t.resultado = !p.laboratorio && eventos.status === 200 && (estado === "Finalizado" || estado === "EnJuego")
      ? { estado, goles: golesDesdeEventos(eventos.json.items, p.local, p.visitante) } : null;
    const clave = `${estado}|${simulando}|${Boolean(ADMIN)}`;
    if (p.laboratorio || clave === t.estadoActual) return;
    t.estadoActual = clave;
    t.acciones.replaceChildren();
    if (!ADMIN) return;
    const accionar = async (ev, ruta, despues) => {
      ev.stopPropagation();
      ev.target.disabled = true;
      const r = await pedir("/control/sim/" + ruta, "POST");
      if (r.status === 401) { await actualizarAdmin(); ir(actual); return; }
      if (!r.json?.ok) { ev.target.disabled = false; alert(r.json?.mensaje || "No se pudo."); return; }
      if (despues) despues();
    };
    if (simulando) t.acciones.append(h("button", { class: "boton exito", onclick: () => { location.hash = "vivo/" + p.codigo; } }, "Ver en vivo"));
    else if (estado === "Finalizado" || estado === "EnJuego") {
      t.acciones.append(h("button", { class: "boton secundario", onclick: (e) => {
        if (confirm(`Reiniciar ${p.codigo}: borra lo que escribió la simulación en las seis bases. ¿Seguir?`)) accionar(e, `reiniciar/${p.codigo}`, () => { t.estadoActual = null; });
        else e.stopPropagation();
      } }, "↺ Reiniciar"));
    } else {
      t.acciones.append(h("button", { class: "boton exito", onclick: (e) => accionar(e, `jugar/${p.codigo}`, () => { location.hash = "vivo/" + p.codigo; }) }, "▶ Simular partido"));
    }
  }));
}

// Tabla de posiciones por grupo (3 puntos el triunfo, 1 el empate; desempata diferencia y goles a favor).
function pintarPosiciones(caja, tarjetas) {
  const grupos = {};
  for (const t of tarjetas) {
    const g = (grupos[t.p.grupo] ||= {});
    for (const [eq, nombre] of [[t.p.local, t.p.local_nombre], [t.p.visitante, t.p.visitante_nombre]]) {
      g[eq] ||= { eq, nombre, pj: 0, g: 0, e: 0, p: 0, gf: 0, gc: 0, pts: 0, vivo: false };
    }
    if (!t.resultado) continue;
    const [A, B] = [t.p.local, t.p.visitante];
    const ga = t.resultado.goles[A], gb = t.resultado.goles[B];
    for (const [eq, f, c] of [[A, ga, gb], [B, gb, ga]]) {
      const fila = g[eq];
      fila.pj += 1; fila.gf += f; fila.gc += c;
      if (f > c) { fila.g += 1; fila.pts += 3; } else if (f === c) { fila.e += 1; fila.pts += 1; } else fila.p += 1;
      if (t.resultado.estado === "EnJuego") fila.vivo = true;
    }
  }
  const orden = (x, y) => y.pts - x.pts || (y.gf - y.gc) - (x.gf - x.gc) || y.gf - x.gf || x.eq.localeCompare(y.eq);
  caja.replaceChildren(h("h2", { class: "fecha-fixture" }, "Posiciones"),
    ...Object.keys(grupos).sort().map((grupo) => h("div", { class: "tarjeta tabla-grupo" },
      h("h3", {}, `Grupo ${grupo}`),
      tabla([
        { t: "", v: (f) => h("b", {}, f.eq) }, { t: "PJ", num: true, v: (f) => f.pj }, { t: "G", num: true, v: (f) => f.g },
        { t: "E", num: true, v: (f) => f.e }, { t: "P", num: true, v: (f) => f.p }, { t: "DG", num: true, v: (f) => (f.gf - f.gc > 0 ? "+" : "") + (f.gf - f.gc) },
        { t: "Pts", num: true, v: (f) => h("b", {}, f.pts, f.vivo ? h("span", { class: "en-juego", title: "Incluye un partido en juego" }, " *") : null) },
      ], Object.values(grupos[grupo]).sort(orden)))),
    h("p", { class: "explica" }, "Cuentan los partidos Finalizado o EnJuego en IRIS (* = en juego, provisorio), con los goles de Neo4j. ",
      "Los de laboratorio (F2030-001 y F2030-006) no suman: son datos de prueba."));
}

// --- Partido en vivo ------------------------------------------------------------------

const ORDEN_VIVO = ["mongodb", "neo4j", "iris", "influxdb", "cassandra", "redis"];
const QUE_GUARDA = {
  mongodb: ["Planteles y estadísticas de jugadores", "Lee los planteles al sembrar (dato maestro). Al final suma goles, tarjetas y partidos jugados ($inc)."],
  neo4j: ["Partido, sede, convocados y eventos", "Cada gol, tarjeta o cambio es un nodo Evento unido al Partido y al Jugador."],
  iris: ["El objeto Partido y su máquina de estados", "Pendiente → EnJuego → Finalizado por la API (PATCH). Los eventos se guardan adentro del objeto."],
  influxdb: ["Estadísticas y audiencia por segundo", "Por cada segundo de partido: 2 puntos de estadísticas (equipos) y 12 de audiencia (regiones). ~80.000 por partido."],
  cassandra: ["Comentarios de los hinchas (LATAM)", "En lotes de hasta 1.000 por request, en la partición (partido, bloque de 5 min) y en la vista por usuario."],
  redis: ["Marcador en vivo y sesiones", "Caché del partido (SET … EX 60) y la sesión de cada hincha que comenta, en un pipeline por lote (TTL 30 min)."],
};

function renderVivo(codigo) {
  const sec = h("section", { class: "seccion vivo" }, h("p", { class: "explica" }, "Cargando…"));
  (async () => {
    const r = await pedir("/control/sim/fixture");
    if (r.status !== 200) { sec.replaceChildren(h("h1", {}, "En vivo"), avisoSimulador(r)); return; }
    const p = r.json.find((x) => x.codigo === codigo);
    if (!p) { sec.replaceChildren(h("h1", {}, "Ese partido no está en el fixture"), h("p", {}, h("a", { href: "#fixture" }, "← Volver al fixture"))); return; }
    armarVivo(sec, p);
  })();
  return sec;
}

function armarVivo(sec, p) {
  const A = p.local, B = p.visitante;
  const estado = { ultimo: 0, st: null, iris: null, cache: null, goles: { [A]: 0, [B]: 0 }, eventosNeo: [] };

  // Tablero
  const golesA = h("b", {}, "0"), golesB = h("b", {}, "0");
  const minuto = h("div", { class: "tb-minuto" }, "–");
  const chipIris = h("span", { class: "estado-partido" }, "…");
  const fuente = h("span", { class: "tb-fuente" });
  const narracion = h("div", { class: "tb-narracion", "aria-live": "polite" });
  const equipoGrande = (cod, nombre) => h("div", { class: "tb-equipo" }, h("b", {}, cod), h("span", {}, nombre));
  const tablero = h("div", { class: "tablero" },
    h("div", { class: "tb-info" }, `Grupo ${p.grupo} · ${p.codigo} · ${p.estadio}, ${p.ciudad} · ${fechaLarga(p.hora_local.slice(0, 10))}, ${p.hora_local.slice(11)} h`),
    h("div", { class: "tb-fila" }, equipoGrande(A, p.local_nombre),
      h("div", { class: "tb-centro" }, h("div", { class: "tb-goles" }, golesA, h("span", {}, "–"), golesB), minuto),
      equipoGrande(B, p.visitante_nombre)),
    h("div", { class: "tb-pie" }, h("span", {}, "Estado en IRIS: ", chipIris), fuente),
    narracion);

  // Linea de tiempo del partido
  const relleno = h("div", { class: "pg-relleno" });
  const marcas = h("div", { class: "pg-marcas" });
  const progreso = h("div", { class: "progreso", title: "Minutos jugados" }, relleno, h("div", { class: "pg-et", style: "left:50%" }), marcas);

  // Volumen: cuanto se escribe, contra lo proyectado
  const volumen = h("div", { class: "volumen" }, h("p", { class: "explica", style: "margin:0" }, "El volumen aparece cuando el partido está en el simulador."));

  // Controles
  const controles = h("div", { class: "controles" });
  const msg = h("span", { class: "explica", style: "margin:0" });
  const accion = async (ruta, boton) => {
    if (boton) boton.disabled = true;
    const r = await pedir("/control/sim/" + ruta, "POST");
    if (r.status === 401) { msg.textContent = "La sesión de admin venció: volvé a entrar."; await actualizarAdmin(); return; }
    msg.textContent = r.json?.ok ? "" : (r.json?.mensaje || "No se pudo.");
    await sondear();
  };
  const bSembrar = h("button", { class: "boton secundario", onclick: (e) => accion(`sembrar/${p.codigo}`, e.target) }, "Sembrar");
  const bJugar = h("button", { class: "boton exito", onclick: (e) => accion(`jugar/${p.codigo}`, e.target) }, "▶ Jugar");
  const bPausa = h("button", { class: "boton secundario", onclick: (e) => accion(estado.st?.en_marcha ? "pausar" : "reanudar", e.target) }, "⏸ Pausa");
  const selVel = h("select", { class: "selector", title: "Cuánto dura un minuto de juego", onchange: () => accion(`velocidad?s=${selVel.value}`) },
    [["0.25", "muy rápido · 0,25 s por minuto"], ["0.5", "rápido · 0,5 s por minuto"], ["1", "normal · 1 s por minuto"], ["2", "lento · 2 s por minuto"]].map(([v, t]) => h("option", { value: v }, t)));
  const selInt = h("select", { class: "selector", title: "Cuántos comentarios llegan (el pico proyectado en el Hito 6 es ~300/s)",
    onchange: () => accion(`intensidad?x=${selInt.value}`) },
  [["1", "comentarios: proyectado · pico ~300/s"], ["3", "comentarios: ×3 · pico ~900/s"], ["10", "comentarios: ×10 · pico ~3.000/s"]].map(([v, t]) => h("option", { value: v }, t)));
  const bReiniciar = h("button", { class: "boton peligro", onclick: (e) => {
    if (confirm(`Reiniciar ${p.codigo}: borra lo que escribió la simulación en las seis bases (Mongo resta lo que sumó). ¿Seguir?`)) accion(`reiniciar/${p.codigo}`, e.target);
  } }, "↺ Reiniciar");
  const bProyector = h("button", { class: "boton secundario boton-proyector", title: "Tecla P", onclick: () => alternarProyector() }, "⛶ Modo proyector");
  if (p.laboratorio) controles.append(h("div", { class: "aviso-caja" }, "Partido de laboratorio del Hito 10: lo usan los flujos de la demo, así que no se simula. Se puede mirar."));
  else if (ADMIN) controles.append(h("span", { class: "ctl-titulo" }, "Admin"), bSembrar, bJugar, bPausa, selVel, selInt, bReiniciar, msg);
  else controles.append(h("div", { class: "aviso-caja" }, "Modo hincha: se ve el partido, pero para simularlo hay que ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); abrirLogin(); } }, "entrar como admin"), "."));
  controles.append(bProyector);

  // Paneles por base
  const paneles = {};
  const grilla = h("div", { class: "paneles" }, ORDEN_VIVO.map((b) => {
    const cuenta = h("span", { class: "pb-cuenta" }, "0 escrituras");
    const feed = h("ul", { class: "pb-feed" }, h("li", { class: "pb-vacio" }, "Todavía no escribió nada."));
    const lecturaEstado = h("span", { class: "mono" });
    const lectura = h("div", { class: "pb-lectura" }, h("p", { class: "explica" }, "…"));
    const el = h("div", { class: "panel-base", style: `--base:${BASES[b].color}` });
    paneles[b] = { el, cuenta, feed, lectura, lecturaEstado, vacio: true };
    el.append(
      h("div", { class: "pb-cab" }, etiquetaBase(b), cuenta),
      h("h3", {}, QUE_GUARDA[b][0]), h("p", { class: "pb-que" }, QUE_GUARDA[b][1]),
      h("div", { class: "pb-sub" }, "Escribe el simulador"), feed,
      h("div", { class: "pb-sub" }, "Lee la API ", lecturaEstado), lectura);
    return el;
  }));

  // Registro completo
  const registroLista = h("ol", { class: "registro" });
  const registroCuenta = h("span", {}, "0");
  const registro = h("details", { class: "tarjeta registro-caja" }, h("summary", {}, "Registro completo del simulador (", registroCuenta, " operaciones)"), registroLista);

  sec.replaceChildren(
    h("p", { class: "volver" }, h("a", { href: "#fixture" }, "← Fixture")),
    tablero, progreso, volumen, controles,
    h("p", { class: "bajada", style: "margin-top:1rem" }, "Cada recuadro es una base. Arriba, lo que el simulador ", h("b", {}, "escribe"),
      " en esa base (con el comando real); abajo, lo que la ", h("b", {}, "API devuelve"), " de esa misma base, unos segundos después. ",
      "Todo pasa por la API: cada escritura es una ruta (las de carga, solo admin) que termina en el adaptador de una sola base."),
    grilla, registro);

  // --- Lo que escribe el simulador ---
  function entrada(e, completa) {
    const via = e.via === "lectura" ? "lectura" : "vía API";
    return h("li", { class: "entrada" + (e.ok ? "" : " mala") + (completa ? "" : " nueva") },
      h("div", { class: "en-cab" }, completa ? etiquetaBase(e.base in BASES ? e.base : "api") : null, h("b", {}, e.accion), h("span", { class: "via " + e.via }, via),
        e.status ? h("span", { class: "status s" + String(e.status)[0] }, e.status) : null,
        h("span", { class: "mono" }, e.minuto ? minutoTexto(e.minuto) : e.fase), e.ms !== null ? h("span", { class: "mono ms" }, fmtMs(e.ms)) : null,
        completa ? h("span", { class: "mono ms" }, e.hora) : null),
      h("pre", { class: "en-detalle" }, e.detalle), e.error ? h("div", { class: "en-error" }, e.error) : null);
  }
  function procesarLog(log) {
    for (const e of log) {
      if (e.base === "sim") {
        narracion.textContent = e.detalle;
        narracion.classList.toggle("mal", !e.ok);
      } else if (paneles[e.base]) {
        const pn = paneles[e.base];
        if (pn.vacio) { pn.feed.replaceChildren(); pn.vacio = false; }
        const li = entrada(e, false);
        pn.feed.prepend(li);
        setTimeout(() => li.classList.remove("nueva"), 1200);
        pn.el.classList.remove("latido"); void pn.el.offsetWidth; pn.el.classList.add("latido");  // reinicia la animacion
        while (pn.feed.children.length > 4) pn.feed.lastChild.remove();
      }
      registroLista.prepend(entrada(e, true));
      while (registroLista.children.length > 300) registroLista.lastChild.remove();
    }
    registroCuenta.textContent = registroLista.children.length;
  }

  // --- Estado del simulador (cada 0,7 s) ---
  async function sondear() {
    const r = await pedir(`/control/sim/estado?desde=${estado.ultimo}`);
    if (r.status !== 200) { narracion.textContent = "El simulador no responde."; return; }
    const st = r.json;
    estado.ultimo = st.ultimo;
    const esEste = st.partido && st.partido.codigo === p.codigo;
    estado.st = esEste ? st : null;
    if (esEste) {
      procesarLog(st.log);
      for (const b of ORDEN_VIVO) paneles[b].cuenta.textContent = `${miles(st.contadores[b])} filas escritas`;
      pintarProgreso(st);
      pintarVolumen(st);
    } else if (st.ocupado && st.partido) {
      narracion.textContent = `El simulador está ocupado con ${st.partido.codigo} (${st.partido.local} vs ${st.partido.visitante}).`;
    }
    pintarMinuto();
    pintarControles(st, esEste);
  }
  function pintarProgreso(st) {
    const fin = st.fin || 90;
    relleno.style.width = `${Math.min(100, (st.minuto / fin) * 100)}%`;
    if (marcas.children.length !== st.eventos.length) {
      marcas.replaceChildren(...st.eventos.map((e) => h("span", {
        class: "pg-marca " + (e.equipo === A ? "local" : "visita"), style: `left:${Math.min(98.5, Math.max(1.5, (e.minuto / fin) * 100))}%`,
        title: `${minutoTexto(e.minuto)} ${e.tipo} · ${e.jugador} (${e.equipo})${e.sale ? " por " + e.sale : ""}`,
      }, ICONO[e.tipo] || "•")));
    }
  }
  function pintarVolumen(st) {
    const v = st.volumen;
    if (!v) return;
    const alcanza = v.objetivo_s === 0 || v.logrado_s >= 0.95 * v.objetivo_s;
    const total = Object.values(v.por_pais).reduce((a, b) => a + b, 0) || 1;
    const nombres = Object.fromEntries(st.region.paises.map((x) => [x.codigo, x.nombre]));
    const paises = Object.entries(v.por_pais).sort((a, b) => b[1] - a[1]).slice(0, 6);
    volumen.replaceChildren(
      h("div", { class: "vol-tasa" + (alcanza ? "" : " corto") },
        h("span", { class: "vol-titulo" }, `Comentarios de ${st.region.nombre} por segundo`),
        h("b", {}, miles(v.logrado_s)), h("span", { class: "vol-obj" }, `objetivo ${miles(v.objetivo_s)}/s · pico logrado ${miles(v.pico_logrado_s)}/s`),
        h("span", { class: "vol-obj" }, `intensidad: ${st.intensidades[st.intensidad] || st.intensidad}`)),
      h("div", { class: "vol-grafico" }, graficoTasa(v.historial), h("span", { class: "vol-obj" }, "por minuto de juego: objetivo (línea) y escrito (área)")),
      h("div", { class: "vol-cifras" },
        h("div", {}, h("b", {}, miles(v.comentarios)), h("span", {}, "comentarios (Cassandra)")),
        h("div", {}, h("b", {}, miles(v.sesiones)), h("span", {}, "hinchas con sesión (Redis)")),
        h("div", {}, h("b", {}, miles(v.puntos_influx)), h("span", {}, "puntos (InfluxDB)"))),
      h("div", { class: "vol-paises" }, h("span", { class: "vol-titulo" }, `Origen · ${st.region.nombre}`),
        paises.map(([cod, n]) => h("div", { class: "vol-pais", title: `${nombres[cod] || cod}: ${miles(n)} comentarios` },
          h("span", {}, cod), h("i", { style: `width:${Math.max(3, (n / total) * 100 * 2.2)}%` }), h("span", { class: "mono" }, `${Math.round((n / total) * 100)}%`)))));
  }
  function pintarMinuto() {
    const st = estado.st;
    const fase = st?.fase;
    let texto, clase = "";
    if (fase === "jugando") { texto = minutoTexto(st.minuto); clase = "corriendo"; }
    else if (fase === "entretiempo") texto = "Entretiempo";
    else if (fase === "sembrando") texto = "Sembrando…";
    else if (fase === "reiniciando") texto = "Reiniciando…";
    else if (fase === "sembrado") texto = "Previa";
    else if (fase === "finalizado") texto = "Final";
    else texto = { Finalizado: "Final", EnJuego: "En juego", Pendiente: "Previa" }[estado.iris] || "Sin cargar";
    if (st && !st.en_marcha && (fase === "jugando" || fase === "entretiempo")) { texto += " · pausa"; clase = ""; }
    minuto.textContent = texto;
    minuto.className = "tb-minuto " + clase;
  }
  function pintarControles(st, esEste) {
    if (!ADMIN || p.laboratorio) return;
    const fase = esEste ? st.fase : "libre";
    const ocupadoOtro = st.ocupado && !esEste;
    const corriendo = fase === "jugando" || fase === "entretiempo";
    bSembrar.disabled = ocupadoOtro || st.ocupado || estado.iris === "Finalizado" || estado.iris === "EnJuego";
    bJugar.disabled = ocupadoOtro || st.ocupado || estado.iris === "Finalizado" || (estado.iris === "EnJuego" && !corriendo);
    bPausa.disabled = !corriendo;
    bPausa.textContent = st.en_marcha ? "⏸ Pausa" : "▶ Seguir";
    selVel.disabled = ocupadoOtro;
    if (document.activeElement !== selVel) selVel.value = String(st.seg_por_minuto);
    selInt.disabled = ocupadoOtro;
    if (document.activeElement !== selInt) selInt.value = String(st.intensidad);
    bReiniciar.disabled = ocupadoOtro || fase === "sembrando" || fase === "reiniciando";
    if (ocupadoOtro) msg.textContent = `El simulador está con ${st.partido.codigo}.`;
    else if (msg.textContent.startsWith("El simulador está con")) msg.textContent = "";
  }

  // --- Lo que devuelve la API (cada 2,5 s; el marcador, cada 1 s) ---
  const estadoLectura = (pn, rs) => {
    const estados = [...new Set(rs.map((x) => x.status))];
    pn.lecturaEstado.textContent = rs.length > 2 && estados.length === 1
      ? `${rs.length} × ${estados[0]} · máx ${fmtMs(Math.max(...rs.map((x) => x.ms || 0)))}`
      : rs.map((x) => `${x.status} · ${fmtMs(x.ms)}`).join("  ");
    pn.lecturaEstado.className = "mono " + (rs.some((x) => x.status >= 500 || x.status === 0) ? "lectura-mal" : "");
  };
  let vueltasSinCache = 0;
  async function leerMarcador() {
    // Caché vencida y partido quieto: se vuelve a mirar cada 5 s y no cada 1 s (cada 404 ensucia la consola).
    const quieto = !estado.st || !["sembrando", "sembrado", "jugando", "entretiempo"].includes(estado.st.fase);
    if (estado.cache === null && quieto && vueltasSinCache++ % 5 !== 0) return;
    const r = await leer(`/partidos/${p.codigo}/cache`);
    let c = null;
    if (r.status === 200) { try { c = JSON.parse(r.json.contenido); } catch { c = null; } }
    estado.cache = c;
    if (c) vueltasSinCache = 0;
    if (c && "goles_a" in c) {
      golesA.textContent = c.goles_a; golesB.textContent = c.goles_b;
      fuente.textContent = `Marcador: caché de Redis vía API (actualizada ${c.actualizado}, vence a los 60 s)`;
    } else {
      golesA.textContent = estado.goles[A]; golesB.textContent = estado.goles[B];
      fuente.textContent = r.status === 404 ? "Marcador: no hay caché en Redis (404: venció o no se cargó) → contado desde los eventos de Neo4j"
        : `Marcador: Redis no respondió (${r.status}) → contado desde los eventos de Neo4j`;
    }
  }
  async function leerBases() {
    const st = estado.st;
    const R = (ruta) => leer(ruta);
    const hasta = st?.instante ? new Date(Date.parse(st.instante) + 60000).toISOString().slice(0, 19) + "Z" : null;
    const desde = p.kickoff_utc;
    const ultimoBloque = Object.keys(st?.bloques || {}).sort().pop();
    const bloqueVer = st?.fase === "finalizado" ? ultimoBloque
      : st?.bloque_actual && st.bloques?.[st.bloque_actual] ? st.bloque_actual : ultimoBloque || st?.bloque_actual;
    const [ev, iris, eqA, eqB, ses] = await Promise.all([R(`/partidos/${p.codigo}/eventos?limite=100`), R(`/partidos/${p.codigo}/entidad-compleja`),
      R(`/equipos/${A}`), R(`/equipos/${B}`), st?.hincha_ejemplo ? R(`/sesiones/${st.hincha_ejemplo}`) : Promise.resolve({ status: 404, ms: 0 })]);

    // Neo4j
    estadoLectura(paneles.neo4j, [ev]);
    if (ev.status === 200) {
      estado.eventosNeo = ev.json.items;
      estado.goles = golesDesdeEventos(ev.json.items, A, B);
      const ult = [...ev.json.items].sort((a, b) => b.minuto - a.minuto).slice(0, 4);
      paneles.neo4j.lectura.replaceChildren(h("p", { class: "pb-dato" }, h("b", {}, ev.json.items.length), " eventos con ", h("code", {}, `(:Evento)-[:OCURRE_EN]->(:Partido {codigo:'${p.codigo}'})`)),
        ult.length ? h("ul", { class: "pb-lista" }, ult.map((e) => h("li", {}, `${minutoTexto(e.minuto)} ${ICONO[e.tipo] || ""} ${e.jugador_nombre} ${e.jugador_apellido} · ${equipoDe(e.jugador_codigo)}`))) : null);
    } else paneles.neo4j.lectura.replaceChildren(ev.status === 404 ? h("p", { class: "explica" }, "El partido no existe en Neo4j (404): todavía no se sembró.") : errorApi(ev));

    // IRIS
    estadoLectura(paneles.iris, [iris]);
    estado.iris = iris.status === 200 ? iris.json.estado : iris.status === 404 ? null : estado.iris;
    chipIris.className = "estado-partido " + (iris.status === 200 ? iris.json.estado : "");
    chipIris.textContent = iris.status === 200 ? iris.json.estado : iris.status === 404 ? "no existe (404)" : `sin respuesta (${iris.status})`;
    paneles.iris.lectura.replaceChildren(iris.status === 200
      ? h("div", {}, h("p", { class: "pb-dato" }, h("span", { class: "estado-partido " + iris.json.estado }, iris.json.estado), " · árbitro ", h("b", {}, iris.json.arbitro)),
        h("p", { class: "pb-dato" }, h("b", {}, iris.json.eventos.length), " eventos adentro del objeto (relación padre-hijo)"))
      : iris.status === 404 ? h("p", { class: "explica" }, "IRIS no tiene este partido (404): todavía no se sembró.") : errorApi(iris));

    // MongoDB
    const goleadores = [...new Set(estado.eventosNeo.filter((e) => e.tipo === "Gol").map((e) => e.jugador_codigo))].slice(0, 3);
    const terminado = estado.iris === "Finalizado";
    const jugs = terminado ? await Promise.all(goleadores.map((c) => R(`/jugadores/${c}`))) : [];
    estadoLectura(paneles.mongodb, [eqA, eqB, ...jugs]);
    paneles.mongodb.lectura.replaceChildren(eqA.status === 200 && eqB.status === 200
      ? h("div", {}, h("p", { class: "pb-dato" }, `Ranking FIFA: ${A} `, h("b", {}, "#" + eqA.json.ranking_fifa), ` · ${B} `, h("b", {}, "#" + eqB.json.ranking_fifa),
        ` · planteles de ${eqA.json.cantidad_jugadores ?? "?"} y ${eqB.json.cantidad_jugadores ?? "?"}`),
        terminado && jugs.length ? h("ul", { class: "pb-lista" }, jugs.filter((j) => j.status === 200).map((j) => h("li", {},
          `${j.json.nombre} ${j.json.apellido} (${j.json._id}): `, h("b", {}, `${j.json.estadisticas?.goles ?? "?"} goles`), ` en ${j.json.estadisticas?.partidos_jugados ?? "?"} partidos`)))
          : h("p", { class: "explica", style: "margin:.2rem 0 0" }, terminado ? "Sin goles para consolidar." : "Las estadísticas de los jugadores se suman cuando termina el partido."))
      : errorApi(eqA.status !== 200 ? eqA : eqB));

    // Redis
    const c = estado.cache;
    estadoLectura(paneles.redis, [ses]);
    paneles.redis.lectura.replaceChildren(
      h("p", { class: "pb-dato" }, "Caché: ", c ? h("code", {}, `${c.estado} · ${c.minuto}' · ${c.goles_a}-${c.goles_b}`) : h("b", {}, "vacía (404)")),
      h("p", { class: "pb-dato" }, h("b", {}, miles(st?.volumen?.sesiones)), " hinchas con sesión. Por ejemplo ", h("code", {}, st?.hincha_ejemplo || "—"), ": ",
        ses.status === 200 ? h("span", {}, h("b", {}, `${ses.json.paginas_vistas} páginas`), `, vence en ${Math.floor(ses.json.segundos_restantes / 60)}:${String(ses.json.segundos_restantes % 60).padStart(2, "0")}`)
          : ses.status === 404 ? h("b", {}, "no hay (404)") : `sin respuesta (${ses.status})`));

    // Cassandra
    if (bloqueVer) {
      const co = await R(`/partidos/${p.codigo}/comentarios?bloque_horario=${bloqueVer}&limite=3`);
      estadoLectura(paneles.cassandra, [co]);
      paneles.cassandra.lectura.replaceChildren(
        h("p", { class: "pb-dato" }, "Partición ", h("code", {}, `('${p.codigo}', '${bloqueVer}')`)),
        co.status === 200 ? (co.json.items.length ? h("ul", { class: "pb-lista" }, co.json.items.map((x) => h("li", {}, h("span", { class: "chip-pais" }, paisDe(x.usuario_id)), " ",
          h("b", {}, x.usuario_nombre), " ", x.contenido)))
          : h("p", { class: "explica" }, "Sin comentarios en este bloque.")) : errorApi(co),
        Object.keys(st?.bloques || {}).length ? h("p", { class: "pb-dato" }, "Partición más cargada: ", h("b", {}, `${miles(Math.max(...Object.values(st.bloques)))} filas`),
          ` · ${Object.keys(st.bloques).length} bloques de 5 min`) : null,
        Object.keys(st?.bloques || {}).length ? h("div", { class: "bloques" }, Object.entries(st.bloques).sort().map(([b, n]) =>
          h("span", { class: "bloque" + (b === bloqueVer ? " actual" : ""), title: `bloque_horario ${b}: ${n} comentarios` }, `${b.slice(8, 10)}:${b.slice(10)} · ${n}`))) : null);
    } else {
      paneles.cassandra.lectura.replaceChildren(h("p", { class: "explica" }, "Sin bloque para mirar: la consulta exige partido y bloque_horario (no existe \"todos los comentarios\")."));
    }

    // InfluxDB
    if (hasta) {
      const ventana = `desde=${desde}&hasta=${hasta}`;
      const [sa, sb, au] = await Promise.all([R(`/partidos/${p.codigo}/estadisticas/por-minuto?equipo_id=${A}&${ventana}`),
        R(`/partidos/${p.codigo}/estadisticas/por-minuto?equipo_id=${B}&${ventana}`), R(`/partidos/${p.codigo}/audiencia?${ventana}`)]);
      estadoLectura(paneles.influxdb, [sa, sb, au]);
      if (sa.status === 200 && sb.status === 200) {
        const minutos = (r) => r.json.items.map((x) => ({ ...x, time: x.minuto }));
        const ua = sa.json.items.at(-1), ub = sb.json.items.at(-1);
        const muestras = sa.json.items.reduce((n, x) => n + (x.muestras || 0), 0);
        const regiones = au.status === 200 ? au.json.items : [];
        const maxAud = Math.max(1, ...regiones.map((x) => x.pico));
        paneles.influxdb.lectura.replaceChildren(
          graficoVivo([{ nombre: A, color: "var(--serie-1)", puntos: minutos(sa) }, { nombre: B, color: "var(--serie-2)", puntos: minutos(sb) }], p.kickoff_utc, st?.fin || 90),
          ua && ub ? h("p", { class: "pb-dato" }, `Posesión por minuto (AVG de ${miles(muestras)} muestras de 1 s por equipo, date_bin) · pases ${A} ${ua.pases_completados} / ${B} ${ub.pases_completados} · tiros ${ua.tiros} / ${ub.tiros} (MAX)`) : null,
          regiones.length ? h("div", { class: "audiencia" }, h("span", { class: "vol-titulo" }, "Audiencia por región · pico (MAX)"),
            regiones.slice(0, 6).map((x) => h("div", { class: "vol-pais" + (REGIONES_LATAM.has(x.region) ? " latam" : ""), title: `promedio ${miles(Math.round(x.promedio))} · ${x.muestras} muestras` },
              h("span", {}, x.region.replace("_", " ").toLowerCase()), h("i", { style: `width:${(x.pico / maxAud) * 100}%` }),
              h("span", { class: "mono" }, `${(x.pico / 1e6).toFixed(2)} M`)))) : null);
      } else paneles.influxdb.lectura.replaceChildren(errorApi(sa.status !== 200 ? sa : sb));
    } else {
      estadoLectura(paneles.influxdb, []);
      paneles.influxdb.lectura.replaceChildren(h("p", { class: "explica" }, "La consulta es por ventana de tiempo: se arma cuando el partido está en el simulador."));
    }
  }

  mientrasVisible(sec, sondear, 700);
  mientrasVisible(sec, leerMarcador, 1000);
  mientrasVisible(sec, leerBases, 2500);
}

// Comentarios por segundo, minuto a minuto: objetivo (linea) contra lo escrito (area).
function graficoTasa(historial) {
  const W = 300, H = 70;
  const datos = (historial || []).filter((x) => x.momento === "juego");
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "grafico-tasa", role: "img", "aria-label": "Comentarios por segundo" });
  if (datos.length < 2) return svg;
  const max = Math.max(...datos.map((x) => Math.max(x.objetivo, x.logrado)), 1);
  const X = (m) => (m / Math.max(90, datos.at(-1).minuto)) * W, Y = (v) => H - 4 - (v / max) * (H - 10);
  const linea = (campo) => datos.map((x, i) => `${i ? "L" : "M"}${X(x.minuto).toFixed(1)},${Y(x[campo]).toFixed(1)}`).join(" ");
  svg.append(s("path", { d: `${linea("logrado")} L${X(datos.at(-1).minuto)},${H} L${X(datos[0].minuto)},${H} Z`, fill: "rgba(30,158,106,.28)", stroke: "none" }));
  svg.append(s("path", { d: linea("objetivo"), fill: "none", stroke: "#0B1437", "stroke-width": 1.4, "stroke-dasharray": "3 2" }));
  svg.append(s("text", { x: 2, y: 10, "font-size": 9, fill: "#4A5578" }, `${Math.round(max).toLocaleString("es-AR")}/s`));
  return svg;
}

// Posesion por minuto de juego (InfluxDB). Eje x: minuto de partido (se descuenta el entretiempo).
function graficoVivo(series, kickoff, fin) {
  const W = 400, H = 210, m = { i: 34, d: 74, a: 8, b: 20 };
  const t0 = Date.parse(kickoff);
  const minutoDe = (t) => { const x = (Date.parse(t.endsWith("Z") ? t : t + "Z") - t0) / 60000; return x > 45 ? x - 15 : x; };
  const xMax = Math.max(fin, 10);
  const X = (v) => m.i + (v / xMax) * (W - m.i - m.d);
  // Eje y segun los datos (la posesion acumulada se estabiliza rapido): de a 5 puntos, simetrico respecto del 50%.
  const vals = series.flatMap((x) => x.puntos.map((q) => q.posesion_pct));
  const amplitud = Math.min(50, Math.max(10, Math.ceil((Math.max(0, ...vals.map((v) => Math.abs(v - 50))) + 3) / 5) * 5));
  const yMin = 50 - amplitud, yMax = 50 + amplitud;
  const Y = (v) => H - m.b - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * (H - m.a - m.b);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Posesión por minuto de juego", class: "grafico-vivo" });
  for (const v of [yMin, 50, yMax]) {
    svg.append(s("line", { x1: m.i, x2: W - m.d, y1: Y(v), y2: Y(v), stroke: v === 50 ? "#C6D1E6" : "#E3E8F2" }));
    svg.append(s("text", { x: m.i - 6, y: Y(v) + 4, "text-anchor": "end", "font-size": 10, fill: "#4A5578" }, v + "%"));
  }
  for (const v of [0, 45, 90]) svg.append(s("text", { x: X(v), y: H - 5, "text-anchor": "middle", "font-size": 10, fill: "#4A5578" }, v + "'"));
  if (!series.some((x) => x.puntos.length)) {
    svg.append(s("text", { x: W / 2 - 20, y: H / 2, "text-anchor": "middle", "font-size": 12, fill: "#4A5578" }, "Todavía no hay puntos en la ventana."));
    return svg;
  }
  const finales = [];
  for (const serie of series) {
    if (!serie.puntos.length) continue;
    const pts = serie.puntos.map((q) => [X(minutoDe(q.time)), Y(q.posesion_pct)]);
    if (pts.length > 1) svg.append(s("path", { d: "M" + pts.map((q) => q[0].toFixed(1) + "," + q[1].toFixed(1)).join(" L"), fill: "none", stroke: serie.color, "stroke-width": 2.2, "stroke-linejoin": "round" }));
    const [ux, uy] = pts.at(-1);
    svg.append(s("circle", { cx: ux, cy: uy, r: 3.5, fill: serie.color }));
    finales.push({ x: ux, y: uy, texto: `${serie.nombre} ${Number(serie.puntos.at(-1).posesion_pct).toFixed(1)}%` });
  }
  // Las dos posesiones suman 100: cerca del 50% las etiquetas se pisan, se separan un poco.
  if (finales.length === 2 && Math.abs(finales[0].y - finales[1].y) < 13) {
    const medio = (finales[0].y + finales[1].y) / 2, arriba = finales[0].y <= finales[1].y ? 0 : 1;
    finales[arriba].y = medio - 7; finales[1 - arriba].y = medio + 7;
  }
  for (const f of finales) svg.append(s("text", { x: f.x + 7, y: f.y + 4, "font-size": 11, "font-weight": 600, fill: "#0B1437" }, f.texto));
  return svg;
}

// --- Modo proyector: sin menu, letra grande y solo la ultima escritura de cada base ---
function alternarProyector(forzar) {
  const activo = forzar ?? !document.body.classList.contains("proyector");
  document.body.classList.toggle("proyector", activo);
  localStorage.setItem("modo-proyector", activo ? "1" : "");
}
if (localStorage.getItem("modo-proyector")) alternarProyector(true);
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "p" || e.key === "P") alternarProyector();
  if (e.key === "Escape" && document.body.classList.contains("proyector")) alternarProyector(false);
});
