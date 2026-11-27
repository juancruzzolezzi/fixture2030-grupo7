# Demo en vivo del Fixture 2030 (Grupo 7)

Una página web para la defensa que muestra cada flujo de datos funcionando contra
la API real del Hito 10 y sus seis bases. Para cada flujo se ve:

- qué base responde y **por qué esa base** (la decisión de diseño);
- la consulta que corre el adaptador (Cypher, CQL, SQL, comandos de Redis…);
- cada request con su **status, tiempo y `request_id`**, y si dio lo esperado;
- los errores que la API tiene que dar (400, 404, 409, 422, 503/504), no solo los casos buenos;
- un botón **«Mirar adentro»** que consulta la base directamente (`cypher-shell`, `cqlsh`,
  `redis-cli`, `mongosh`, `influxdb3 query`, SQL de IRIS) para mostrar que lo que devuelve la
  API es lo que está guardado.

No cambia la API ni las bases. `servidor.py` usa solo la librería estándar de Python: sirve
la página, pasa `/api/...` a la API (así no hace falta CORS) y ejecuta un puñado de acciones
**fijas** sobre los contenedores del Hito 10 (parar o levantar Redis, volver a sembrar Redis
o IRIS). Escucha solo en `127.0.0.1` y ninguna acción recibe texto del navegador.

Arriba de todo está el **Fixture 2030** (tecla **F**): los partidos de la fase de grupos como en
una app de fútbol. Entrando como **admin** se puede **simular un partido**: se siembra y se juega
minuto a minuto, y una pantalla muestra, base por base, cada dato que se escribe y lo que la API
devuelve de esa misma base unos segundos después (ver [Fixture y simulador](#fixture-y-simulador)).

También muestra el **monitoreo del Hito 13**: lee Prometheus en vivo (targets, `database_up`,
operaciones/s, p95 y fallas por base, estado de cada regla de alerta) y embebe los paneles del
dashboard de Grafana. En la falla controlada se ve cuándo Prometheus detecta la caída de Redis y
cómo la alerta `BaseDeDatosCaida` pasa de inactiva a pendiente y a disparada.

```
navegador ──► servidor.py :8080 ──/api───► API Hito 10 :8000 ──► adaptador ──► una sola base
   │                │         └──/prom──► Prometheus :9090 (solo consultas, targets, reglas, alertas)
   │                ├──/control──► docker exec / docker compose (comandos fijos)
   │                └──/control/sim──► simulador.py ──► API Hito 10 (lecturas y rutas /carga) ──► una base por ruta
   └── iframes ──► Grafana :3001 (paneles del dashboard fixture2030)
```

## Preparación (una vez, en la máquina de la defensa)

Lo mismo que el README del Hito 10. En Windows, con **Git Bash**:

```bash
cd fixture2030-hito-10-api-integrada
cp .env.example .env                 # poner passwords propias (no se versiona)
docker compose up -d
py -3.12 -m venv .venv               # o python -m venv .venv
source .venv/Scripts/activate
pip install --only-binary=:all: -r requirements.txt
bash scripts/sembrar_datos.sh        # elige solo un Python que funcione (el venv, si existe)
```

## El día de la demo (10 minutos antes)

Tres terminales (Git Bash):

```bash
# 1) Bases (si no están arriba) y API
cd fixture2030-hito-10-api-integrada
docker compose up -d
bash scripts/iniciar_api.sh

# 2) Monitoreo del Hito 13: Prometheus, Grafana y exporters (la primera vez: cp .env.example .env
#    en fixture2030-hito-13-monitoreo y poner una password para Grafana)
bash fixture2030-demo-en-vivo/monitoreo/iniciar_monitoreo_demo.sh

# 3) La demo
cd fixture2030-demo-en-vivo
py servidor.py                       # Windows (PowerShell o Git Bash); Linux/Mac: python3 servidor.py  →  http://localhost:8080
```

En Windows conviene `py` y no `python`: en PowerShell `python` suele ser el acceso directo de la
Microsoft Store («Python was not found»). `servidor.py` y el simulador usan solo la librería
estándar: no hace falta ninguna venv. La primera vez crea `.env` con una clave de admin al azar
(`DEMO_ADMIN_CLAVE`, el `.env` no se versiona); se puede cambiar por otra (ver `.env.example`).

El simulador escribe por las rutas `/carga` de la API, que piden el token `API_TOKEN_CARGA` del
`.env` del Hito 10 (ver su `.env.example`; la demo lo lee de ahí). Si falta, Preparación lo avisa.

`iniciar_monitoreo_demo.sh` levanta el mismo `docker-compose.yml` del Hito 13 con un override
(`monitoreo/grafana-demo.yml`) que solo cambia Grafana: lo publica en **127.0.0.1:3001**, permite
embeber sus paneles y los muestra sin login con rol Viewer (solo lectura). En la notebook donde se
preparó, el puerto 3000 lo usa un Grafana instalado en Windows como servicio, ajeno al proyecto.
Si el 3000 está libre y se prefiere el script original del Hito 13, arrancar la demo con
`py servidor.py --grafana http://127.0.0.1:3000` (los paneles embebidos necesitan el override).

Abrir `http://localhost:8080`. La sección **0 · Preparación** revisa todo sola (Docker, los seis
contenedores, la API, las seis bases, el token de InfluxDB, que la sesión de Redis no esté por
vencer, que IRIS tenga F2030-006 `EnJuego` y F2030-001 `Finalizado`) y tiene un botón para
arreglar cada cosa. También revisa que Prometheus y Grafana respondan y que Prometheus raspe sus
cinco targets. Después apretar **«Correr todos los flujos»**: tienen que dar **36/36**.

Con letra grande para el proyector: botones **A+ / A−** arriba a la derecha. Teclas **0 a 9**
para cambiar de sección, **F** para el fixture y **E** para la lista de endpoints de la API (cada uno con
una línea de para qué sirve; se compara en vivo con el OpenAPI de la API y marca si algo no coincide).

## Fixture y simulador

El fixture tiene tres grupos de cuatro equipos con dos fechas: doce partidos. **F2030-001** y
**F2030-006** son los datos de laboratorio del Hito 10 (los usan los flujos): se ven, pero no se
simulan ni suman en la tabla. Los **F2030-1xx** son de la demo y se pueden simular y reiniciar
todas las veces que haga falta.

Cada tarjeta se lee por la API: el **estado** sale de IRIS (`Sin cargar` = 404, todavía no se
sembró) y los **goles** de los eventos de Neo4j. Al costado, la **tabla de posiciones** de cada
grupo se arma con esos mismos datos (cuentan los partidos `Finalizado`, y los `EnJuego` como
provisorios), así que se actualiza sola mientras se simula.

**Entrar como admin** (arriba a la derecha) crea la sesión en Redis con el mismo modelo que las de
los hinchas: Hash `fixture2030:sesion:admin`, TTL 30 min, renovado con cada acción (el token se
guarda hasheado y viaja en una cookie `HttpOnly`). Cada acción del simulador la verifica contra
Redis, por la API (`POST /carga/sesiones/admin/verificar`).

**Simular partido** abre la vista en vivo: tablero, línea de tiempo con los eventos, controles de
admin (sembrar, jugar, pausa, velocidad, intensidad de comentarios, reiniciar), la franja de volumen y un recuadro por base. En cada recuadro,
arriba, lo que **escribe el simulador** (la ruta de la API, su status y lo que hace el adaptador)
y, abajo, lo que **lee la API** de esa base. El recuadro se ilumina cada vez que le llega un dato.

**Todo pasa por la API.** Las lecturas, por sus rutas de siempre; las escrituras, por las rutas de
carga para admin (`/carga/...`, header `X-Token-Carga`) que se agregaron al Hito 10 para esto.
Cada ruta termina en el adaptador de **una** base, y queda en las métricas de Prometheus: mientras
se simula, Grafana muestra las operaciones por base subiendo.

| Momento | Base | Qué se escribe | Ruta de la API |
|---|---|---|---|
| Siembra | MongoDB | nada: se **leen** ranking y planteles (dato maestro) | `GET /equipos/{e}` y `/equipos/{e}/jugadores` |
| Siembra | Neo4j | partido, sede, equipos y convocados | `PUT /carga/partidos/{c}` y `.../convocados` |
| Siembra | IRIS | objeto `Partido` en `Pendiente`, con árbitro principal | `PUT /carga/partidos/{c}/entidad-compleja` |
| Siembra | Redis | la caché del partido | `PUT /carga/partidos/{c}/cache` |
| Siembra | Cassandra | comentarios de la previa (en lote) | `POST /carga/partidos/{c}/comentarios/lote` |
| Pitazo y final | IRIS | `Pendiente → EnJuego → Finalizado` | `PATCH /partidos/{c}/estado` |
| Cada minuto | InfluxDB | los 60 segundos del minuto: 120 puntos de estadísticas y 720 de audiencia | `POST /carga/partidos/{c}/estadisticas` y `/audiencia` |
| Cada minuto | Redis | marcador en vivo (`SET … EX 60`) | `PUT /carga/partidos/{c}/cache` |
| Gol, tarjeta, cambio | Neo4j | `(:Jugador)-[:PROTAGONIZA]->(:Evento)-[:OCURRE_EN]->(:Partido)` | `PUT /carga/partidos/{c}/eventos/{ev}` |
| Gol, tarjeta, cambio | IRIS | el evento como hijo del objeto `Partido` | `POST /carga/partidos/{c}/entidad-compleja/eventos` |
| Cada minuto | Cassandra | los comentarios de LATAM de ese minuto (cientos en un gol), en la partición (partido, bloque de 5 min) | `POST /carga/partidos/{c}/comentarios/lote` |
| Cada minuto | Redis | la sesión de cada hincha que comentó (la crea o la renueva) | `POST /carga/sesiones/actividad` (pipeline) |
| Final | MongoDB | goles, tarjetas y partidos jugados de cada jugador | `POST /carga/jugadores/estadisticas` (`$inc`) |

El marcador del tablero se lee de la caché de Redis; si venció, se cuenta desde Neo4j.

### Volumen: a la escala de un Mundial

Las cifras salen de lo que el proyecto ya había proyectado (`masivo.py`):

| Dato | Base | Volumen por partido | De dónde sale |
|---|---|---|---|
| Comentarios de hinchas de **LATAM** (15 países, español y portugués) | Cassandra | ~6.000 a 9.000 con intensidad proyectada; ×3 y ×10 para estresar | Pico de **300 comentarios/s** en un gol (Hito 6) |
| Sesiones de los hinchas que comentan | Redis | ~5.000 a 7.000 hinchas distintos | Una sesión por hincha, TTL 30 min (Hito 7) |
| Estadísticas de a un segundo (2 equipos) y audiencia de a un segundo (12 regiones) | InfluxDB | ~80.000 puntos | 14 puntos por segundo de partido (Hito 8) |

El reloj del partido se comprime (un minuto de juego dura 1 s), pero **la tasa de comentarios no**:
en un gol se escriben ~300 comentarios por segundo real, que es lo que el Hito 6 proyectó y el
Hito 13 nunca llegó a medir. Con la intensidad ×10 se ve el techo de la notebook: ~3.000/s, casi
justo en el segundo que dura el minuto. La franja **Volumen** de la vista en vivo muestra lo logrado
contra el objetivo, minuto a minuto; si la notebook no llega, el número se pone naranja y el minuto
se estira.

Los comentarios van en lotes de hasta 1.000 por request (`POST /carga/partidos/{c}/comentarios/lote`)
a la partición `(partido, bloque de 5 min)` del momento; las sesiones de los que comentaron, en un
solo pipeline de Redis. Los hinchas son 25.000 identidades sintéticas por partido, repartidas por
país (los de los equipos que juegan pesan el triple); pocos comentan mucho y muchos comentan poco.

El **guion de cada partido es fijo** (sale de una semilla): el mismo partido se juega siempre igual,
y se puede ensayar. Un partido dura ~1,5 min a 1 s por minuto. Si una base se cae durante el partido,
sus escrituras quedan en rojo con el status de la API (503/504) y el resto sigue (se puede combinar
con la falla controlada).

**Reiniciar** deja el partido sin cargar, también por la API: borra eventos y partido en Neo4j, el
objeto en IRIS, las particiones de comentarios en Cassandra y las claves en Redis, y **resta en
Mongo** lo que había sumado (queda anotado en `.simulaciones.json`, que no se versiona). InfluxDB
no borra puntos sueltos, y no hace falta: al volver a jugarlo se escriben los mismos puntos (misma
medición, tags y timestamp) y se pisan.

**Modo proyector** (botón o tecla **P**; **Esc** para salir): saca el menú, agranda el tablero y
deja una sola escritura por base, con la ruta y lo que hace el adaptador. Pensado para 1280×720: el
tablero y la primera fila de bases entran en una pantalla; la segunda fila, con un scroll.

Un minuto antes de mostrarlo: entrar como admin, abrir el partido a simular y apretar **P**.
Para la defensa alcanza con **F → Simular partido** y recorrer los seis recuadros mientras juega.

## Qué mostrar en cada sección

| Tecla | Sección | Base | Qué demuestra | Qué decir |
|---|---|---|---|---|
| 1 | Un partido, seis bases | todas | Una pantalla de F2030-006 armada con 10 requests en paralelo, cada una con su base, status y tiempo | Ninguna request combina dos bases: el código del partido es lo que las une |
| 2 | Equipos y jugadores | MongoDB | Documento por clave, filtro indexado y paginado; 404 y 400 | «Mirar adentro → explain»: el filtro usa `IXSCAN` sobre `ix_confederacion` |
| 3 | Partido y eventos | Neo4j | Partido con equipos y sede en una consulta; eventos recorriendo dos relaciones | Se dibuja el grafo que devolvió la consulta. Comparar con Cassandra: mismo partido, otro patrón |
| 4 | Comentarios | Cassandra | Lectura por partición completa; sin bloque es 422; publicar con clave de idempotencia | El precio de la partición. **El reintento deja dos filas**: es el hallazgo del Hito 12, la demo lo muestra y lo cuenta |
| 5 | Sesiones y caché | Redis | TTL con cuenta regresiva, el token no sale, caché acierto → DEL → fallo → DEL idempotente | Ausente y vencida son el mismo 404 |
| 6 | Estadísticas en vivo | InfluxDB | Ventana temporal ARG vs ESP en un gráfico; AVG de la muestra, MAX del acumulado; SUM es 400 | Sumar 1+2+3 tiros daría 6, y es falso |
| 7 | Objeto y estado | IRIS | Objeto completo navegado en IRIS; 409 al volver de Finalizado; mismo estado = sin cambios | «Mirar adentro»: los mismos objetos vistos como tabla SQL |
| 8 | Monitoreo | Prometheus + Grafana | Targets UP, `database_up` y p95 por base desde PromQL en vivo, reglas de alerta, seis paneles del dashboard de Grafana. Botón «Generar tráfico durante 30 s» para que los gráficos se muevan | Qué panel, qué valor y qué decisión tomaríamos si empeora. Neo4j, Cassandra, InfluxDB e IRIS no tienen exporter: se miden a través de la API |
| 9 | Falla controlada | Redis | Para Redis de verdad: sesión 504, las otras cinco 200, salud `degraded`. Al lado, «Lo que ve Prometheus de Redis» y los paneles de Grafana: `database_up` y `redis_up` pasan a 0 (~10 s) y la alerta se pone pendiente. Lo levanta y se recupera sin reiniciar la API; la sesión sigue | Qué se cayó, qué siguió, qué se perdería (sesiones, no datos del torneo), cuándo avisó el monitoreo |

Encaja en el bloque **Operación** (11:00 a 14:00) del `guion_de_20_minutos.md` del Hito 13: los
flujos 3 (Neo4j) y 4 (Cassandra) son los dos de `defensa/demo.md`. Monitoreo y falla (teclas 8
y 9) sirven para el bloque **Evidencia**. Si sobra tiempo o lo preguntan, el resto.

**La alerta en firing** tarda entre 1 y 2 min (la regla pide `for: 1m`, evaluada cada 15 s; en la
prueba tardó 85 s). «Correr la prueba de falla completa» no la espera: dura menos de 1 min. Para
mostrarla, ejecutar a mano «Sembrar la sesión» y «Detener Redis», después «Esperar la alerta» y
recién ahí seguir con «Levantar Redis». Si no hay tiempo, conviene lo que ya dice `defensa/demo.md`:
mostrar la evidencia de una prueba ya corrida.

## Qué datos cambia

| Acción | Qué toca | Cómo se deshace |
|---|---|---|
| Publicar comentario (Cassandra) | Filas nuevas en el bloque `203006181810`, propio de la demo | No molesta: la muestra usa `203006181800/05` y la carga del Hito 13 usa `203006182355` |
| Sembrar Redis / caché | Vuelve a escribir la sesión de `user-00001` (TTL 30 min) y la caché de F2030-006 (TTL 60 s) | Es el mismo dato que `scripts/redis/sembrar.sh` |
| Paso opcional «Transición válida» de IRIS | F2030-006 pasa a `Finalizado` por unos segundos | La demo restaura IRIS sola enseguida (también está el paso «Restaurar los partidos de IRIS») |
| Falla controlada | `docker compose stop/start redis` | El paso «Levantar Redis» lo vuelve a levantar. Si se corta, apretarlo a mano |
| Generar tráfico (Monitoreo) | Solo lecturas; antes vuelve a sembrar la sesión de Redis | No hace falta |
| Simular un partido (fixture) | F2030-1xx en Neo4j, IRIS, Cassandra, Redis e InfluxDB; al final, `$inc` en jugadores de Mongo | Botón «Reiniciar» del partido. No toca F2030-001 ni F2030-006 |

«Correr todos los flujos» no toca IRIS ni detiene nada.

## Problemas conocidos (encontrados al prepararla)

Arreglados:

| Problema | Qué pasaba | Arreglo |
|---|---|---|
| `sembrar_datos.sh` se cortaba en MongoDB con «Python was not found» | En Windows `python`/`python3` pueden ser el acceso directo de la Microsoft Store | El script prueba el venv, `py -3`, `python3` y `python`, y usa el primero que funciona de verdad |
| IRIS no levantaba o la API no conectaba | El IRIS del Hito 9 (`fixture2030-iris`) ocupaba el puerto 1972 | Preparación lo detecta y tiene un botón para detenerlo (no borra nada) |
| F2030-006 quedaba `Finalizado` | El paso opcional «Transición válida» de IRIS cambiaba el dato y había que restaurarlo a mano | Después de mostrarlo, la demo restaura IRIS sola |
| Los tiempos de `/salud` daban 0 o 15 ms | La API medía con `time.monotonic`, que en Windows avanza de a ~15 ms | La API mide con `perf_counter`; la barra de salud vuelve a mostrar los ms |
| «El simulador no está disponible» | El simulador necesitaba los drivers de las bases (y la venv del Hito 10) | Ahora escribe todo por la API: solo librería estándar, anda con cualquier Python |
| «Entrar como admin» pedía una clave que no existía | Faltaba `.env` | La primera vez se crea con una clave al azar |
| La consola del navegador se llenaba de 404 | Partidos sin sembrar y caché vencida dan 404, y el fixture los consulta cada pocos segundos | Esas lecturas llegan como 200 con el status real en `X-Demo-Status`; la página sigue mostrando el 404 |
| Las escrituras en InfluxDB tardaban 200-900 ms | InfluxDB 3 confirmaba recién al guardar el WAL en disco | El simulador escribe con `no_sync=true` (~2 ms); el punto se lee igual enseguida |

No son errores (es como está diseñado):

- **La caché de Redis aparece como «fallo»**: vence a los 60 s. Las secciones 1 y 5 la vuelven a sembrar.
- **La sesión de `user-00001` dio 404**: vence a los 30 min. Botón «Sembrar Redis» en Preparación.
- **Los 4xx de los flujos** (y en la consola, al correrlos): son los casos de error que la API tiene que dar.

Dependen de la máquina:

- **Grafana en el puerto 3000 no es el del proyecto**: si hay un Grafana instalado en Windows, ocupa
  el 3000. Por eso la demo publica el del Hito 13 en el 3001.
- **El target `fixture-api` aparece DOWN**: Prometheus corre en Docker y entra a la API por
  `host.docker.internal:8000`; en Windows el firewall puede bloquear el puerto 8000. Preparación lo
  avisa. Se arregla con una regla de entrada para el puerto 8000 en el Firewall de Windows (como
  administrador); en la notebook donde se preparó no hizo falta.

## Plan B

Si algo no levanta, la misma página lo muestra (la barra de arriba marca la base caída y cada paso
dice qué falló): es lo que defendemos. Si no hay Docker, quedan la presentación y las capturas de
`fixture2030-hito-13-monitoreo/evidencia/`.

## Archivos

```
servidor.py        servidor + proxy a la API y a Prometheus + acciones fijas sobre Docker (sin dependencias)
simulador.py       fixture, guion de cada partido y escrituras por las rutas /carga de la API
masivo.py          volumen: hinchas de LATAM, tasa de comentarios, estadisticas y audiencia por segundo
.env.example       usuario y clave del admin de la demo (copiar a .env)
monitoreo/         override de Grafana para la demo y script para levantar el monitoreo del Hito 13
web/index.html     estructura de la página
web/app.js         definición de los flujos (pasos, status esperado, explicación) y dibujo de resultados
web/fixture.js     fixture, login de admin y vista del partido en vivo
web/endpoints.js   vista de los endpoints de la API, con una linea de para que sirve cada uno
web/estilos.css    estilos (misma paleta que defensa/presentacion.html)
web/fuentes.css    fuentes embebidas de la presentación (funciona sin internet)
```

Para agregar un paso a un flujo alcanza con sumar un objeto en `FLUJOS` de `web/app.js`
(`titulo`, `metodo`, `ruta`, `esperado` y, si hace falta, `render`).
