# Demo en vivo del Fixture 2030 (Grupo 7)

Una sola pantalla para mostrar el proyecto en 2 o 3 minutos: se **simula un partido del Mundial**
y se ve, en vivo, cómo cada base de datos recibe los datos que le tocan con un volumen como el de un
partido real, cómo la API los lee de vuelta, qué endpoints se usan y cómo responde el sistema
(salud y métricas de Prometheus).

```
navegador ──► servidor.py :8080 ──/api (GET)──► API Hito 10 :8000 ──► un adaptador ──► una base
                    │           └──/prom──────► Prometheus :9090 (solo consultas)
                    └──/control/sim──► simulador.py ──► API Hito 10 (lecturas y rutas /carga, solo admin)
```

## La pantalla

Pensada para proyectar: entra completa en 1280×720 (con **F11**, pantalla completa). Un solo botón:
**▶ Simular partido**.

- **Arriba**: el partido (marcador, minuto, estado oficial en IRIS) y los **comentarios por segundo**
  de los hinchas de LATAM, con el pico y el total.
- **Al medio**: las seis bases, cada una con lo que guarda en palabras simples, las filas que escribe
  (y por segundo), el **endpoint** que está usando, **"✓ La API lo lee"** (lo escrito, leído de vuelta
  por la API) y sus métricas de Prometheus (llamadas/s, p95, errores).
- **Abajo**: **salud y métricas del sistema** (bases arriba, requests/s, p95 de la API, errores) y los
  **endpoints usados** en la simulación, con una línea de para qué sirve cada uno.

Cada base tiene un botón **Ver datos** que abre una ventana con lo que guardó, para cualquier persona
y con la forma de su modelo (todo leído por la API, se actualiza solo cada 3 s):

| Base | Cómo se ve |
|---|---|
| Cassandra | **Columnas**: una partición por bloque de 5 minutos (se elige cuál), con la clave de partición arriba y las filas ordenadas por hora |
| Neo4j | **Grafo**: el partido en el centro, cada jugada conectada al jugador que la hizo, y cada jugador a su equipo |
| InfluxDB | **Serie de tiempo**: la posesión minuto a minuto de los dos equipos, pases, tiros y personas conectadas por región |
| Redis | **Clave → valor**: la caché del marcador y las sesiones de los últimos hinchas, con su vencimiento |
| IRIS | **Objeto**: el Partido con su árbitro y sus eventos como objetos hijos, y la máquina de estados |
| MongoDB | **Documentos**: los dos equipos y los goleadores, con sus estadísticas adentro |

Arriba a la derecha: Swagger, Grafana y Prometheus (enlaces), tamaño de letra (A− / A+) y el ingreso
de admin, necesario para simular.

## Qué escribe un partido simulado

Todo pasa por la API del Hito 10: las lecturas por sus rutas de siempre y las escrituras por las
**rutas de carga** (`/carga/...`, header `X-Token-Carga`), que terminan cada una en **una** base.

| Base | Qué se guarda | Volumen por partido |
|---|---|---|
| Cassandra | Comentarios de hinchas de **LATAM** (15 países, español y portugués), en la partición (partido, bloque de 5 min) | ~3.000 a 9.000; pico de **~300 por segundo** en un gol, como proyectó el Hito 6 |
| InfluxDB | Estadísticas de los equipos y audiencia de 12 regiones, **de a un segundo** | ~80.000 puntos (14 por segundo de partido, como el modelo del Hito 8) |
| Redis | Marcador en vivo (caché de 60 s) y la sesión de cada hincha que comenta | miles de sesiones |
| Neo4j | Partido, convocados y cada gol, tarjeta o cambio unido al jugador | ~15 eventos |
| IRIS | El objeto Partido: Pendiente → En juego → Finalizado, con sus eventos | 1 objeto |
| MongoDB | Se leen los planteles; al final se suman goles, tarjetas y partidos jugados | ~30 jugadores |

El reloj del partido se acelera (un partido dura 50 s, 75 s o 1:40), pero **la tasa de comentarios
no**: en un gol se escriben de verdad ~300 comentarios por segundo. Cada partido sale de una semilla
fija: se juega siempre igual, y se puede ensayar. Si el partido elegido ya se jugó, el botón lo
reinicia (borra lo que escribió, por la API, y resta en Mongo lo que había sumado) y lo vuelve a jugar.

## Cómo levantarla

Una vez, en la máquina de la defensa (en Windows, con **Git Bash**):

```bash
cd fixture2030-hito-10-api-integrada
cp .env.example .env                 # passwords propias y API_TOKEN_CARGA (un valor largo al azar)
docker compose up -d
py -3.12 -m venv .venv && source .venv/Scripts/activate
pip install --only-binary=:all: -r requirements.txt
bash scripts/sembrar_datos.sh        # carga los datos y compila las clases de IRIS
```

El día de la demo, en tres terminales:

```bash
# 1) Bases y API
cd fixture2030-hito-10-api-integrada && docker compose up -d && bash scripts/iniciar_api.sh

# 2) Monitoreo del Hito 13 (Prometheus y Grafana; la primera vez: cp .env.example .env en el Hito 13)
bash fixture2030-demo-en-vivo/monitoreo/iniciar_monitoreo_demo.sh

# 3) La demo  →  http://localhost:8080
cd fixture2030-demo-en-vivo && py servidor.py      # Linux/Mac: python3 servidor.py
```

En Windows conviene `py` y no `python` (en PowerShell `python` suele ser el acceso directo de la
Microsoft Store). `servidor.py` y el simulador usan solo la librería estándar. La primera vez se crea
`.env` en esta carpeta con una clave de admin al azar (`DEMO_ADMIN_CLAVE`); se puede cambiar.

`iniciar_monitoreo_demo.sh` levanta el `docker-compose.yml` del Hito 13 con un override
(`monitoreo/grafana-demo.yml`) que publica Grafana en **127.0.0.1:3001** (en la notebook donde se
preparó, el 3000 lo usa un Grafana de Windows ajeno al proyecto) y permite verlo sin login, solo lectura.

Antes de presentar: abrir la página, entrar como admin y elegir un partido sin jugar (la pantalla
sugiere uno).

## Si algo falla

| Pasa | Qué hacer |
|---|---|
| "El simulador no responde" | `servidor.py` no está corriendo, o la API no está en el puerto 8000. |
| "Entrar como admin" dice que falta la clave | Falta `.env` en esta carpeta: arrancar `servidor.py` lo crea. |
| El simulador no escribe (errores 503 de carga) | Falta `API_TOKEN_CARGA` en el `.env` del Hito 10: agregarlo y reiniciar la API. |
| Errores en IRIS al cargar | Recompilar las clases: `docker exec -i h10-iris iris session IRIS -U USER < scripts/iris/compilar.txt` (en el Hito 10, desde Git Bash). |
| "Salud y métricas" dice que Prometheus no responde | Levantar el monitoreo (paso 2). El resto de la pantalla funciona igual. |
| Una base aparece caída (punto rojo) | Las demás siguen funcionando: es lo que defiende el diseño. `docker compose up -d` en el Hito 10. |

## Archivos

```
servidor.py        sirve la pagina, pasa las lecturas a la API y a Prometheus, y maneja el simulador
simulador.py       el fixture, el guion de cada partido y las escrituras por las rutas /carga de la API
masivo.py          el volumen: hinchas de LATAM, tasa de comentarios, estadisticas y audiencia por segundo
.env.example       usuario y clave del admin de la demo (copiar a .env)
monitoreo/         override de Grafana y script para levantar el monitoreo del Hito 13
web/index.html     la pagina
web/demo.js        la pantalla
web/datos.js       las ventanas "Ver datos" (una vista por modelo)
web/comun.js       utilidades, barra de arriba, login de admin y la descripcion de cada endpoint
web/estilos.css    estilos (misma paleta que defensa/presentacion.html)
web/fuentes.css    fuentes embebidas (funciona sin internet)
```
