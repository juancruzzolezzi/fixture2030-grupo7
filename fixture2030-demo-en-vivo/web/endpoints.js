/* Vista "Endpoints": todos los endpoints de la API del Hito 10 que usa el proyecto, con una linea
 * que dice para que sirve. La lista se compara en vivo con el OpenAPI de la API (/openapi.json):
 * si la API tiene un endpoint que no esta aca, o al reves, la vista lo marca.
 * Se carga antes que app.js: usa sus utilidades (h, BASES, etiquetaBase...) recien cuando se las llama. */
"use strict";

// [metodo, ruta, base, para que sirve, donde lo usa la demo]
const ENDPOINTS = [
  { grupo: "Consultas", nota: "Públicas, solo lectura. Cada una termina en una sola base.", items: [
    ["GET", "/equipos", "mongodb", "Lista las selecciones, con filtro por confederación y paginado.", "flujos"],
    ["GET", "/equipos/{codigo}", "mongodb", "Ficha de una selección por su código FIFA (ranking, confederación, plantel).", "flujos · simulador"],
    ["GET", "/equipos/{codigo}/jugadores", "mongodb", "Plantel de una selección, con filtro por posición.", "flujos · simulador"],
    ["GET", "/jugadores/{codigo}", "mongodb", "Ficha de un jugador con sus estadísticas acumuladas.", "flujos · en vivo"],
    ["GET", "/partidos/{codigo}", "neo4j", "El partido con sus dos equipos y la sede, en una consulta de grafo.", "flujos · fixture"],
    ["GET", "/partidos/{codigo}/eventos", "neo4j", "Goles, tarjetas y cambios del partido con quién los protagonizó.", "flujos · fixture · en vivo"],
    ["GET", "/partidos/{codigo}/entidad-compleja", "iris", "El objeto Partido completo: estado, árbitro y eventos.", "flujos · fixture · en vivo"],
    ["GET", "/partidos/{codigo}/comentarios", "cassandra", "Últimos comentarios de un bloque de 5 minutos (exige el bloque).", "flujos · en vivo"],
    ["GET", "/sesiones/{usuario_id}", "redis", "Sesión de un usuario y cuánto le queda antes de vencer.", "flujos · en vivo"],
    ["GET", "/partidos/{codigo}/cache", "redis", "Marcador en vivo guardado en caché (vence a los 60 s).", "flujos · en vivo"],
    ["GET", "/partidos/{codigo}/estadisticas", "influxdb", "Puntos crudos de un equipo en una ventana de tiempo.", "flujos"],
    ["GET", "/partidos/{codigo}/estadisticas/agregacion", "influxdb", "Un valor resumido de la ventana: AVG de la posesión, MAX de pases o tiros.", "flujos"],
    ["GET", "/partidos/{codigo}/estadisticas/por-minuto", "influxdb", "La serie del partido resumida por minuto (date_bin), para el gráfico.", "en vivo"],
    ["GET", "/partidos/{codigo}/audiencia", "influxdb", "Pico y promedio de usuarios conectados por región.", "en vivo"],
  ] },
  { grupo: "Escrituras públicas", nota: "Las tres escrituras que la API tenía desde el Hito 10.", items: [
    ["POST", "/partidos/{codigo}/comentarios", "cassandra", "Publica un comentario; la misma clave de idempotencia no lo duplica.", "flujos"],
    ["PATCH", "/partidos/{codigo}/estado", "iris", "Avanza el estado del partido (Pendiente → EnJuego → Finalizado); lo ilegal da 409.", "flujos · simulador"],
    ["DELETE", "/partidos/{codigo}/cache", "redis", "Invalida la caché del partido (repetirlo no es error).", "flujos · simulador"],
  ] },
  { grupo: "Carga (solo admin)", nota: "Header X-Token-Carga. Alta y desarrollo de un partido; las usa el simulador. Sin token configurado, 503.", items: [
    ["PUT", "/carga/partidos/{codigo}", "neo4j", "Da de alta el partido en el grafo: equipos, sede y relaciones.", "simulador"],
    ["PUT", "/carga/partidos/{codigo}/convocados", "neo4j", "Carga los jugadores convocados y los une a su selección.", "simulador"],
    ["PUT", "/carga/partidos/{codigo}/eventos/{evento_codigo}", "neo4j", "Registra un gol, tarjeta o cambio unido al partido y al jugador.", "simulador"],
    ["DELETE", "/carga/partidos/{codigo}", "neo4j", "Borra el partido y sus eventos del grafo.", "simulador (reiniciar)"],
    ["PUT", "/carga/partidos/{codigo}/entidad-compleja", "iris", "Crea el objeto Partido en Pendiente, con su árbitro.", "simulador"],
    ["POST", "/carga/partidos/{codigo}/entidad-compleja/eventos", "iris", "Agrega un evento al objeto; si el partido terminó, 409.", "simulador"],
    ["DELETE", "/carga/partidos/{codigo}/entidad-compleja", "iris", "Borra el objeto Partido y sus eventos.", "simulador (reiniciar)"],
    ["POST", "/carga/partidos/{codigo}/estadisticas", "influxdb", "Escribe estadísticas de los equipos, de a un segundo.", "simulador"],
    ["POST", "/carga/partidos/{codigo}/audiencia", "influxdb", "Escribe usuarios conectados por región, de a un segundo.", "simulador"],
    ["POST", "/carga/jugadores/estadisticas", "mongodb", "Suma (o resta) goles, tarjetas y partidos jugados a cada jugador.", "simulador"],
    ["PUT", "/carga/partidos/{codigo}/cache", "redis", "Guarda el marcador en vivo en la caché.", "simulador"],
    ["PUT", "/carga/sesiones/{usuario_id}", "redis", "Crea una sesión (la del admin), con el token guardado hasheado.", "login de admin"],
    ["POST", "/carga/sesiones/{usuario_id}/verificar", "redis", "Comprueba el token de una sesión y la renueva.", "login de admin"],
    ["POST", "/carga/sesiones/{usuario_id}/actividad", "redis", "Registra actividad de un usuario y renueva sus 30 minutos.", "—"],
    ["DELETE", "/carga/sesiones/{usuario_id}", "redis", "Cierra una sesión.", "logout de admin"],
    ["POST", "/carga/sesiones/actividad", "redis", "Crea o renueva miles de sesiones de hinchas en un pipeline.", "simulador"],
    ["POST", "/carga/sesiones/borrar", "redis", "Cierra muchas sesiones de una vez.", "simulador (reiniciar)"],
    ["POST", "/carga/partidos/{codigo}/comentarios/lote", "cassandra", "Escribe hasta 2.000 comentarios de un pico en una partición.", "simulador"],
    ["DELETE", "/carga/partidos/{codigo}/comentarios", "cassandra", "Borra una partición de comentarios (partido y bloque).", "simulador (reiniciar)"],
    ["DELETE", "/carga/usuarios/{usuario_id}/comentarios", "cassandra", "Borra la vista por usuario de un usuario.", "pruebas"],
    ["POST", "/carga/usuarios/comentarios/borrar", "cassandra", "Borra la vista por usuario de miles de usuarios.", "simulador (reiniciar)"],
  ] },
  { grupo: "Operación", nota: "Para saber si la API y las bases responden, y para Prometheus.", items: [
    ["GET", "/salud", "api", "Estado y milisegundos de cada base (con ?forzar=true no usa lo guardado).", "barra de arriba · preparación"],
    ["GET", "/salud/vivo", "api", "¿Responde el proceso de la API? No toca ninguna base.", "preparación"],
    ["GET", "/salud/listo", "api", "¿Puede atender? up, degraded o down (503 si no hay ninguna base).", "—"],
    ["GET", "/metrics", "monitoreo", "Métricas en formato Prometheus (lo raspa cada 15 s).", "monitoreo"],
  ] },
];

function renderEndpoints() {
  const filtro = h("input", { class: "filtro-endpoints", type: "search", placeholder: "Filtrar por ruta, base o descripción…", "aria-label": "Filtrar endpoints" });
  const cuerpo = h("div", {});
  const aviso = h("div", {});
  const total = ENDPOINTS.reduce((n, g) => n + g.items.length, 0);
  let enLaApi = null; // Set de "METODO ruta" que publica el OpenAPI de la API

  const pintar = () => {
    const q = filtro.value.trim().toLowerCase();
    cuerpo.replaceChildren(...ENDPOINTS.map((g) => {
      const filas = g.items.filter((e) => !q || e.join(" ").toLowerCase().includes(q));
      if (!filas.length) return null;
      return h("div", { class: "tarjeta grupo-endpoints" },
        h("h3", {}, g.grupo, h("small", {}, ` · ${filas.length}`)), h("p", { class: "explica" }, g.nota),
        h("table", { class: "datos endpoints" },
          h("thead", {}, h("tr", {}, h("th", {}, "Método"), h("th", {}, "Ruta"), h("th", {}, "Base"), h("th", {}, "Para qué sirve"), h("th", {}, "Dónde lo usamos"))),
          h("tbody", {}, filas.map(([metodo, ruta, base, para, donde]) => {
            const falta = enLaApi && ruta !== "/metrics" && !enLaApi.has(`${metodo} ${ruta}`);
            return h("tr", { class: falta ? "falta" : null },
              h("td", {}, h("span", { class: "metodo " + metodo }, metodo)),
              h("td", {}, h("code", {}, ruta), falta ? h("span", { class: "nota-falta" }, " no está en la API") : null),
              h("td", {}, BASES[base] ? etiquetaBase(base) : base),
              h("td", {}, para),
              h("td", { class: "donde" }, donde));
          }))));
    }));
  };
  filtro.addEventListener("input", pintar);
  pintar();

  // Comparar con lo que la API publica de verdad.
  fetch("/api/openapi.json").then((r) => r.json()).then((esquema) => {
    enLaApi = new Set(Object.entries(esquema.paths).flatMap(([ruta, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${ruta}`)));
    const listados = new Set(ENDPOINTS.flatMap((g) => g.items.map(([m, r]) => `${m} ${r}`)));
    const sinDescribir = [...enLaApi].filter((x) => !listados.has(x));
    aviso.replaceChildren(sinDescribir.length
      ? h("div", { class: "aviso-caja" }, `La API tiene ${sinDescribir.length} endpoint(s) que esta lista no describe: `, sinDescribir.join(", "))
      : h("p", { class: "explica" }, `✓ Coincide con el OpenAPI de la API en vivo: ${enLaApi.size} operaciones (más /metrics, que no se publica en el OpenAPI).`));
    pintar();
  }).catch(() => aviso.replaceChildren(h("p", { class: "explica" }, "No se pudo leer el OpenAPI de la API (¿está levantada?): la lista no se comparó.")));

  return h("section", { class: "seccion" },
    h("h1", {}, "Endpoints de la API"),
    h("p", { class: "bajada" }, `Los ${total} endpoints de la API del Hito 10 que usa el proyecto, con lo que hace cada uno. `,
      "El detalle (parámetros, cuerpos, respuestas y errores) está en ", h("a", { href: "http://localhost:8000/docs", target: "_blank", rel: "noopener" }, "Swagger"), "."),
    h("div", { class: "acciones" }, filtro), aviso, cuerpo);
}
