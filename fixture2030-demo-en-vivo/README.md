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

También muestra el **monitoreo del Hito 13**: lee Prometheus en vivo (targets, `database_up`,
operaciones/s, p95 y fallas por base, estado de cada regla de alerta) y embebe los paneles del
dashboard de Grafana. En la falla controlada se ve cuándo Prometheus detecta la caída de Redis y
cómo la alerta `BaseDeDatosCaida` pasa de inactiva a pendiente y a disparada.

```
navegador ──► servidor.py :8080 ──/api───► API Hito 10 :8000 ──► adaptador ──► una sola base
   │                │         └──/prom──► Prometheus :9090 (solo consultas, targets, reglas, alertas)
   │                └──/control──► docker exec / docker compose (comandos fijos)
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
bash scripts/sembrar_datos.sh        # con el venv ACTIVADO (ver "Problemas conocidos")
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
python servidor.py                   # o: py -3.12 servidor.py  →  http://localhost:8080
```

`iniciar_monitoreo_demo.sh` levanta el mismo `docker-compose.yml` del Hito 13 con un override
(`monitoreo/grafana-demo.yml`) que solo cambia Grafana: lo publica en **127.0.0.1:3001**, permite
embeber sus paneles y los muestra sin login con rol Viewer (solo lectura). En la notebook donde se
preparó, el puerto 3000 lo usa un Grafana instalado en Windows como servicio, ajeno al proyecto.
Si el 3000 está libre y se prefiere el script original del Hito 13, arrancar la demo con
`python servidor.py --grafana http://127.0.0.1:3000` (los paneles embebidos necesitan el override).

Abrir `http://localhost:8080`. La sección **0 · Preparación** revisa todo sola (Docker, los seis
contenedores, la API, las seis bases, el token de InfluxDB, que la sesión de Redis no esté por
vencer, que IRIS tenga F2030-006 `EnJuego` y F2030-001 `Finalizado`) y tiene un botón para
arreglar cada cosa. También revisa que Prometheus y Grafana respondan y que Prometheus raspe sus
cinco targets. Después apretar **«Correr todos los flujos»**: tienen que dar **36/36**.

Con letra grande para el proyector: botones **A+ / A−** arriba a la derecha. Teclas **0 a 9**
para cambiar de sección.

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
| Pasos opcionales de IRIS | F2030-006 pasa a `Finalizado` | Paso «Restaurar los partidos de IRIS» (o el botón de Preparación) |
| Falla controlada | `docker compose stop/start redis` | El paso «Levantar Redis» lo vuelve a levantar. Si se corta, apretarlo a mano |
| Generar tráfico (Monitoreo) | Solo lecturas; antes vuelve a sembrar la sesión de Redis | No hace falta |

«Correr todos los flujos» no toca IRIS ni detiene nada.

## Problemas conocidos (encontrados al prepararla)

- **`sembrar_datos.sh` se corta en MongoDB con «Python was not found»**: en Windows, `python`
  puede ser el acceso directo de la Microsoft Store. Correrlo con el venv del Hito 10 activado.
- **IRIS no levanta o la API no conecta a IRIS**: si quedó corriendo el contenedor del Hito 9
  (`fixture2030-iris`), ocupa el puerto 1972. `docker stop fixture2030-iris` (no borra nada).
- **La caché de Redis aparece como «fallo»**: vence a los 60 s, es lo esperado. Las secciones 1 y 5
  tienen un botón para volver a sembrarla.
- **La sesión dio 404**: vence a los 30 min. Botón «Sembrar Redis» en Preparación.
- **Grafana en el puerto 3000 no es el del proyecto**: si hay un Grafana instalado en Windows, ocupa
  el 3000 y el contenedor del Hito 13 no puede usarlo. Por eso la demo usa el 3001.
- **El target `fixture-api` aparece DOWN**: Prometheus corre en Docker y entra a la API por
  `host.docker.internal:8000`; en Windows el firewall puede bloquear el puerto 8000. Preparación lo avisa.
- **F2030-006 aparece `Finalizado`**: alguien ejecutó el paso opcional de IRIS. Botón «Restaurar IRIS».
- **Los tiempos de `/salud` dan 0 o 15 ms**: la API mide con `time.monotonic`, que en Windows salta
  de a ~15 ms. La demo mide cada request con `perf_counter` en `servidor.py`; los tiempos de cada
  paso son esos.

## Plan B

Si algo no levanta, la misma página lo muestra (la barra de arriba marca la base caída y cada paso
dice qué falló): es lo que defendemos. Si no hay Docker, quedan la presentación y las capturas de
`fixture2030-hito-13-monitoreo/evidencia/`.

## Archivos

```
servidor.py        servidor + proxy a la API y a Prometheus + acciones fijas sobre Docker (sin dependencias)
monitoreo/         override de Grafana para la demo y script para levantar el monitoreo del Hito 13
web/index.html     estructura de la página
web/app.js         definición de los flujos (pasos, status esperado, explicación) y dibujo de resultados
web/estilos.css    estilos (misma paleta que defensa/presentacion.html)
web/fuentes.css    fuentes embebidas de la presentación (funciona sin internet)
```

Para agregar un paso a un flujo alcanza con sumar un objeto en `FLUJOS` de `web/app.js`
(`titulo`, `metodo`, `ruta`, `esperado` y, si hace falta, `render`).
