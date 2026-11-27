# -*- coding: utf-8 -*-
"""
Demo en vivo del Fixture 2030 (Grupo 7).

Servidor chico, solo con la libreria estandar de Python (no hace falta venv):

  /            la pagina de la demo (carpeta web/)
  /api/...     pasa la request tal cual a la API del Hito 10 (por defecto
               http://127.0.0.1:8000) y agrega cuanto tardo. Asi la pagina no
               necesita CORS y la API no cambia en nada.
  /control/... un punado de acciones FIJAS sobre los contenedores del Hito 10
               (parar/levantar Redis, volver a sembrar Redis o IRIS) y consultas
               de solo lectura "adentro" de cada base, para mostrar que lo que
               devuelve la API es lo que hay guardado.
  /control/sim el simulador de partidos (simulador.py): siembra y juega un partido del
               fixture escribiendo en las seis bases. Las acciones piden sesion de
               admin (la sesion vive en Redis). Todo lo que escribe pasa por las rutas
               /carga de la API (token API_TOKEN_CARGA del .env del Hito 10).

Ninguna accion de /control recibe texto del navegador: cada una es un comando
escrito aca. Escucha solo en 127.0.0.1. Las passwords nunca pasan por aca: los
comandos que las necesitan las toman de las variables del propio contenedor.

Uso:  py servidor.py                (Windows; puerto 8080. En Linux/Mac: python3 servidor.py)
      py servidor.py --puerto 8090 --api http://127.0.0.1:8000
"""

import argparse
import http.cookies
import json
import mimetypes
import secrets
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

RAIZ = Path(__file__).resolve().parent
WEB = RAIZ / "web"
H10 = RAIZ.parent / "fixture2030-hito-10-api-integrada"
IRIS_H9 = "fixture2030-iris"  # el IRIS del Hito 9: si quedo corriendo, ocupa el puerto 1972 del Hito 10

# Los mismos datos de laboratorio que siembra el Hito 10 (scripts/sembrar_datos.sh).
PARTIDO = "F2030-006"
BLOQUE_DEMO = "203006181810"  # bloque propio de la demo: no mezcla con la muestra ni con la carga del Hito 13
CONTENEDORES_H10 = ["h10-mongodb", "h10-neo4j", "h10-cassandra", "h10-redis", "h10-influxdb", "h10-iris"]
PROM_PERMITIDO = ("/api/v1/query?", "/api/v1/query_range?", "/api/v1/targets", "/api/v1/alerts", "/api/v1/rules")
COOKIE_ADMIN = "fx_admin"
CONTENEDORES_H13 = ["fixture2030-prometheus", "fixture2030-grafana", "fixture2030-redis-exporter",
                    "fixture2030-mongodb-exporter", "fixture2030-node-exporter"]


def ejecutar(cmd: list[str], entrada: str | None = None, cwd: Path | None = None, timeout: int = 60) -> dict:
    inicio = time.perf_counter()
    try:
        r = subprocess.run(cmd, input=entrada, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", cwd=cwd, timeout=timeout)
        salida, ok = (r.stdout + r.stderr).strip(), r.returncode == 0
    except subprocess.TimeoutExpired:
        salida, ok = f"(sin respuesta en {timeout} s)", False
    except FileNotFoundError:
        salida, ok = "docker no esta en el PATH", False
    return {"ok": ok, "salida": salida, "ms": round((time.perf_counter() - inicio) * 1000)}


def docker_exec(contenedor: str, *args: str, entrada: str | None = None, timeout: int = 60) -> dict:
    return ejecutar(["docker", "exec", "-i", contenedor, *args], entrada=entrada, timeout=timeout)


def compose(*args: str, timeout: int = 90) -> dict:
    return ejecutar(["docker", "compose", *args], cwd=H10, timeout=timeout)


def token_influx() -> str:
    archivo = H10 / ".influxdb3-token"
    return archivo.read_text(encoding="utf-8").strip() if archivo.exists() else ""


# --- Acciones que cambian algo (POST) -------------------------------------------

def sembrar_redis() -> dict:
    """Lo mismo que fixture2030-hito-10-api-integrada/scripts/redis/sembrar.sh: la sesion
    vence a los 30 min y la cache a los 60 s, asi que antes de mostrarlas hay que sembrar."""
    pasos = [
        docker_exec("h10-redis", "redis-cli", "HSET", "fixture2030:sesion:user-00001", "rol", "fan", "estado", "activa",
                    "ultimo_acceso", "2030-06-18T18:00:00Z", "paginas_vistas", "3", "token", "tok-demo-no-real"),
        docker_exec("h10-redis", "redis-cli", "EXPIRE", "fixture2030:sesion:user-00001", "1800"),
        docker_exec("h10-redis", "redis-cli", "SET", f"fixture2030:cache:partido:{PARTIDO}",
                    '{"codigo":"F2030-006","equipo_a":"ARG","equipo_b":"ESP","estado":"EnJuego"}', "EX", "60"),
    ]
    return {"ok": all(p["ok"] for p in pasos), "salida": "sesion user-00001 (TTL 1800 s) y cache F2030-006 (TTL 60 s) sembradas",
            "ms": sum(p["ms"] for p in pasos)}


def sembrar_cache() -> dict:
    r = docker_exec("h10-redis", "redis-cli", "SET", f"fixture2030:cache:partido:{PARTIDO}",
                    '{"codigo":"F2030-006","equipo_a":"ARG","equipo_b":"ESP","estado":"EnJuego"}', "EX", "60")
    r["salida"] = f"SET fixture2030:cache:partido:{PARTIDO} ... EX 60 -> {r['salida']}"
    return r


def restaurar_iris() -> dict:
    """Vuelve F2030-006 a EnJuego y F2030-001 a Finalizado con el mismo metodo que usa la
    siembra del Hito 10 (Fixture.ApiSupport.SembrarPartidosF2030)."""
    return docker_exec("h10-iris", "iris", "session", "IRIS", "-U", "USER",
                       entrada="Do ##class(Fixture.ApiSupport).SembrarPartidosF2030()\nHalt\n", timeout=60)


ACCIONES = {
    "iris-h9/detener": lambda: ejecutar(["docker", "stop", IRIS_H9], timeout=60),  # no borra nada
    "redis/detener": lambda: compose("stop", "redis"),
    "redis/iniciar": lambda: compose("start", "redis"),
    "redis/sembrar": sembrar_redis,
    "redis/sembrar-cache": sembrar_cache,
    "iris/restaurar": restaurar_iris,
}


# --- Vistas "adentro de la base" (GET, solo lectura) ----------------------------

def _cypher(consulta: str) -> dict:
    # La password sale de NEO4J_AUTH dentro del contenedor (igual que sembrar_datos.sh).
    return docker_exec("h10-neo4j", "sh", "-c", 'cypher-shell -u neo4j -p "${NEO4J_AUTH#neo4j/}" --format plain', entrada=consulta)


def _mongo(js: str) -> dict:
    r = docker_exec("h10-mongodb", "sh", "-c",
                    'mongosh -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" '
                    '--authenticationDatabase admin --quiet fixture2030', entrada=js)
    r["salida"] = r["salida"].replace("fixture2030> ", "").strip()  # prompt de mongosh
    return r


def _iris_sql(sql: str) -> dict:
    sql_os = sql.replace('"', '""')  # dentro de un literal de ObjectScript las comillas dobles se duplican
    os_cmd = f'Set rs=##class(%SQL.Statement).%ExecDirect(,"{sql_os}") Do rs.%Display()\nHalt\n'
    r = docker_exec("h10-iris", "iris", "session", "IRIS", "-U", "USER", entrada=os_cmd)
    # Saca el encabezado y el prompt de la sesion ("USER>") para que se lea la tabla.
    r["salida"] = "\n".join(l for l in r["salida"].splitlines()
                            if l.strip() and not l.startswith(("USER>", "Node:"))).strip()
    return r


def _influx(sql: str) -> dict:
    token = token_influx()
    if not token:
        return {"ok": False, "salida": "falta fixture2030-hito-10-api-integrada/.influxdb3-token (correr sembrar_datos.sh)", "ms": 0}
    return docker_exec("h10-influxdb", "influxdb3", "query", "--database", "fixture2030_series", "--token", token, sql)


NATIVO = {
    "mongo/explain": ("db.equipos.find({confederacion: 'CONMEBOL'}).sort({_id: 1}).limit(10).explain('queryPlanner').queryPlanner.winningPlan",
                      lambda c: _mongo(c)),
    "mongo/indices": ("db.equipos.getIndexes().map(i => i.name + '  ' + JSON.stringify(i.key))", lambda c: _mongo(c)),
    "neo4j/eventos": ("MATCH (p:Partido {codigo: 'F2030-006'})<-[:OCURRE_EN]-(ev:Evento)<-[:PROTAGONIZA]-(j:Jugador)\n"
                      "RETURN ev.tipo, ev.minuto, j.apellido;", _cypher),
    "neo4j/vecinos": ("MATCH (p:Partido {codigo: 'F2030-006'})-[r]-(x)\nRETURN type(r) AS relacion, labels(x)[0] AS nodo, "
                      "coalesce(x.codigo, x.nombre) AS clave ORDER BY relacion;", _cypher),
    "cassandra/tabla": ("DESCRIBE TABLE fixture2030.comentarios_por_bloque",
                        lambda c: _hasta(docker_exec("h10-cassandra", "cqlsh", "-e", c), "CLUSTERING ORDER")),
    "cassandra/bloque-demo": (f"SELECT creado_en, comentario_id, usuario_nombre, contenido FROM fixture2030.comentarios_por_bloque "
                              f"WHERE partido_id = '{PARTIDO}' AND bloque_horario = '{BLOQUE_DEMO}'",
                              lambda c: docker_exec("h10-cassandra", "cqlsh", "-e", c)),
    "redis/claves": ("TTL fixture2030:sesion:user-00001 | HGETALL fixture2030:sesion:user-00001 | TTL fixture2030:cache:partido:F2030-006",
                     lambda c: _redis_claves()),
    "influx/puntos": (f"SELECT time, equipo_id, posesion_pct, pases_completados, tiros FROM estadisticas "
                      f"WHERE partido_id = '{PARTIDO}' ORDER BY equipo_id, time", _influx),
    # "Local" va entre comillas: es palabra reservada de SQL.
    "iris/sql": ('SELECT Codigo, "Local", Visitante, Sede, Estado, Arbitro->Nombre AS Arbitro FROM Fixture.Partido '
                 "WHERE Codigo %STARTSWITH 'F2030'", _iris_sql),
}


def _hasta(r: dict, marca: str) -> dict:
    """Corta la salida en la primera linea con `marca` (DESCRIBE trae todas las opciones de la tabla)."""
    lineas = r["salida"].splitlines()
    for i, linea in enumerate(lineas):
        if marca in linea:
            r["salida"] = "\n".join(lineas[: i + 1]) + "\n    ..."
            break
    return r


def _redis_claves() -> dict:
    partes = []
    total = 0
    for args in (["TTL", "fixture2030:sesion:user-00001"], ["HGETALL", "fixture2030:sesion:user-00001"],
                 ["TTL", f"fixture2030:cache:partido:{PARTIDO}"]):
        r = docker_exec("h10-redis", "redis-cli", *args)
        total += r["ms"]
        partes.append(f"> {' '.join(args)}\n{r['salida']}")
    return {"ok": True, "salida": "\n\n".join(partes), "ms": total}


def estado_contenedores() -> dict:
    r = ejecutar(["docker", "ps", "-a", "--format", "{{.Names}}\t{{.Status}}"], timeout=20)
    estados = {}
    for linea in r["salida"].splitlines():
        if "\t" in linea:
            nombre, estado = linea.split("\t", 1)
            estados[nombre] = estado
    def fila(nombre):
        e = estados.get(nombre)
        return {"nombre": nombre, "estado": e or "no existe", "arriba": bool(e and e.startswith("Up"))}
    return {"docker": r["ok"], "h10": [fila(n) for n in CONTENEDORES_H10], "h13": [fila(n) for n in CONTENEDORES_H13],
            "iris_h9": fila(IRIS_H9)}


def url_responde(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=2) as resp:
            return resp.status < 500
    except Exception:  # noqa: BLE001
        return False


# --- HTTP ------------------------------------------------------------------------

class Manejador(BaseHTTPRequestHandler):
    api_url = "http://127.0.0.1:8000"
    prometheus_url = "http://127.0.0.1:9090"
    grafana_url = "http://127.0.0.1:3001"
    server_version = "Fixture2030Demo/1.0"
    sim = None          # simulador.Simulador
    sim_error = None    # por que no se pudo cargar

    def log_message(self, fmt, *args):  # una linea corta por request, sin el ruido por defecto
        # Solo las acciones que cambian algo: el trafico de la demo y los sondeos harian ruido.
        if self.path.startswith(("/control/accion", "/control/sim/sembrar", "/control/sim/jugar", "/control/sim/reiniciar",
                                  "/control/admin/entrar", "/control/admin/salir")):
            print(f"{self.command} {self.path} -> {args[1] if len(args) > 1 else ''}")

    def _json(self, status: int, cuerpo, cookie: str | None = None):
        datos = json.dumps(cuerpo, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(datos)))
        self.send_header("Cache-Control", "no-store")
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        if getattr(self, "_status_real", None):
            self.send_header("X-Demo-Status", str(self._status_real))
        self.end_headers()
        self.wfile.write(datos)

    def _cookie_admin(self) -> str | None:
        galleta = http.cookies.SimpleCookie(self.headers.get("Cookie", ""))
        return galleta[COOKIE_ADMIN].value if COOKIE_ADMIN in galleta else None

    def _cuerpo_json(self) -> dict:
        largo = min(int(self.headers.get("Content-Length") or 0), 10_000)
        try:
            datos = json.loads(self.rfile.read(largo) or b"{}")
        except ValueError:
            return {}
        return datos if isinstance(datos, dict) else {}

    @staticmethod
    def _parametros(consulta: str) -> dict:
        return {k: v for k, _, v in (x.partition("=") for x in consulta.split("&") if x)}

    def _sim_get(self):
        ruta, _, consulta = self.path.partition("?")
        if self.sim is None:
            return self._json(503, {"error": "simulador_no_disponible", "detalle": self.sim_error})
        if ruta == "/control/sim/fixture":
            return self._json(200, self.sim.fixture())
        if ruta == "/control/sim/estado":
            desde = self._parametros(consulta).get("desde", "0")
            return self._json(200, self.sim.estado(int(desde) if desde.isdigit() else 0))
        if ruta == "/control/admin/yo":
            return self._json(200, {"admin": self.sim.admin_validar(self._cookie_admin()), "configurado": bool(self.sim.admin_clave),
                                    "carga": bool(self.sim.token_carga),
                                    "usuario": self.sim.admin_usuario})
        return self._json(404, {"error": "no existe"})

    def _sim_post(self):
        ruta, _, consulta = self.path.partition("?")
        if self.sim is None:
            return self._json(503, {"ok": False, "mensaje": f"El simulador no está disponible: {self.sim_error}"})
        if ruta == "/control/admin/entrar":
            cuerpo = self._cuerpo_json()
            try:
                cookie = self.sim.admin_entrar(str(cuerpo.get("usuario", "")), str(cuerpo.get("clave", "")))
            except (PermissionError, ConnectionError) as e:
                return self._json(503, {"ok": False, "mensaje": str(e)})
            if not cookie:
                return self._json(401, {"ok": False, "mensaje": "Usuario o clave incorrectos."})
            return self._json(200, {"ok": True}, f"{COOKIE_ADMIN}={cookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=1800")
        if ruta == "/control/admin/salir":
            self.sim.admin_salir(self._cookie_admin())
            return self._json(200, {"ok": True}, f"{COOKIE_ADMIN}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")
        # Todo lo demas cambia datos: pide sesion de admin, validada contra Redis en cada accion.
        if not self.sim.admin_validar(self._cookie_admin(), renovar=True):
            return self._json(401, {"ok": False, "mensaje": "Hace falta entrar como admin (o la sesión venció)."})
        partes = ruta[len("/control/sim/"):].split("/")
        accion, codigo = partes[0], (partes[1] if len(partes) > 1 else "")
        if accion in ("sembrar", "jugar", "reiniciar") and codigo:
            ok, mensaje = getattr(self.sim, accion)(codigo)
        elif accion in ("pausar", "reanudar") and not codigo:
            ok, mensaje = getattr(self.sim, accion)()
        elif accion == "intensidad":
            valor = self._parametros(consulta).get("x", "1")
            if not valor.isdigit():
                return self._json(400, {"ok": False, "mensaje": "x tiene que ser 1, 3 o 10"})
            ok, mensaje = self.sim.fijar_intensidad(int(valor))
        elif accion == "velocidad":
            try:
                ok, mensaje = self.sim.velocidad(float(self._parametros(consulta).get("s", "1")))
            except ValueError:
                return self._json(400, {"ok": False, "mensaje": "s tiene que ser un número"})
        else:
            return self._json(404, {"ok": False, "mensaje": "acción desconocida"})
        return self._json(200 if ok else 409, {"ok": ok, "mensaje": mensaje})

    def _estatico(self):
        ruta = self.path.split("?", 1)[0]
        ruta = "/index.html" if ruta in ("", "/") else ruta
        archivo = (WEB / ruta.lstrip("/")).resolve()
        if WEB not in archivo.parents or not archivo.is_file():
            return self._json(404, {"error": "no existe"})
        datos = archivo.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", (mimetypes.guess_type(archivo.name)[0] or "application/octet-stream") + "; charset=utf-8")
        self.send_header("Content-Length", str(len(datos)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(datos)

    def _proxy(self):
        destino = self.api_url + self.path[len("/api"):]
        # Las lecturas que la pagina repite (fixture y partido en vivo) piden la respuesta "envuelta": un 404
        # esperado (partido sin sembrar, cache vencida) vuelve como 200 con el status real en X-Demo-Status.
        # Asi la consola del navegador no se llena de errores que no lo son; la pagina muestra el status real.
        envolver = self.headers.get("X-Demo-Envolver") == "1"
        self._status_real = None
        largo = int(self.headers.get("Content-Length") or 0)
        cuerpo = self.rfile.read(largo) if largo else None
        req = urllib.request.Request(destino, data=cuerpo, method=self.command)
        if self.headers.get("Content-Type"):
            req.add_header("Content-Type", self.headers["Content-Type"])
        inicio = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                status, datos, cabeceras = resp.status, resp.read(), resp.headers
        except urllib.error.HTTPError as e:  # 4xx/5xx de la API: se devuelven tal cual
            status, datos, cabeceras = e.code, e.read(), e.headers
        except Exception as e:  # noqa: BLE001  la API no esta levantada
            if envolver:
                self._status_real = 502
            return self._json(200 if envolver else 502, {"error": {"tipo": "api_no_responde",
                                              "mensaje": f"La API no responde en {self.api_url} ({e.__class__.__name__}). "
                                                         "Levantarla con scripts/iniciar_api.sh del Hito 10."}})
        ms = (time.perf_counter() - inicio) * 1000
        self.send_response(200 if envolver else status)
        self.send_header("X-Demo-Status", str(status))
        self.send_header("Content-Type", cabeceras.get("Content-Type", "application/json"))
        self.send_header("Content-Length", str(len(datos)))
        self.send_header("X-Request-Id", cabeceras.get("X-Request-Id", ""))
        self.send_header("X-Demo-Ms", f"{ms:.1f}")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(datos)

    def _prometheus(self):
        """Solo lectura: consultas, targets y alertas de la API HTTP de Prometheus."""
        ruta = self.path[len("/prom"):]
        if not ruta.startswith(PROM_PERMITIDO):
            return self._json(404, {"error": "ruta de Prometheus no permitida"})
        try:
            with urllib.request.urlopen(self.prometheus_url + ruta, timeout=5) as resp:
                status, datos = resp.status, resp.read()
        except urllib.error.HTTPError as e:
            status, datos = e.code, e.read()
        except Exception as e:  # noqa: BLE001
            return self._json(502, {"status": "error", "error": f"Prometheus no responde en {self.prometheus_url} ({e.__class__.__name__})"})
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(datos)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(datos)

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self._proxy()
        if self.path.startswith("/prom/"):
            return self._prometheus()
        if self.path.startswith("/control/config"):
            # El navegador carga los paneles de Grafana directo desde Grafana (iframe).
            return self._json(200, {"grafana": self.grafana_url.replace("127.0.0.1", "localhost"),
                                    "prometheus": self.prometheus_url.replace("127.0.0.1", "localhost")})
        if self.path.startswith("/control/estado"):
            est = estado_contenedores()
            arriba = {c["nombre"]: c["arriba"] for c in est["h13"]}
            # Se mira el contenedor ademas del puerto: otro programa puede estar usando el 3000.
            return self._json(200, {**est,
                                    "grafana": arriba["fixture2030-grafana"] and url_responde(self.grafana_url + "/api/health"),
                                    "prometheus": arriba["fixture2030-prometheus"] and url_responde(self.prometheus_url + "/-/healthy"),
                                    "token_influx": bool(token_influx())})
        if self.path.startswith(("/control/sim/", "/control/admin/")):
            return self._sim_get()
        if self.path.startswith("/control/nativo/"):
            clave = self.path[len("/control/nativo/"):].split("?", 1)[0]
            if clave not in NATIVO:
                return self._json(404, {"error": f"vista desconocida: {clave}"})
            consulta, funcion = NATIVO[clave]
            return self._json(200, {"consulta": consulta, **funcion(consulta)})
        return self._estatico()

    def do_POST(self):
        if self.path.startswith("/api/"):
            return self._proxy()
        if self.path.startswith("/control/accion/"):
            clave = self.path[len("/control/accion/"):].split("?", 1)[0]
            if clave not in ACCIONES:
                return self._json(404, {"error": f"accion desconocida: {clave}"})
            return self._json(200, ACCIONES[clave]())
        if self.path.startswith(("/control/sim/", "/control/admin/")):
            return self._sim_post()
        return self._json(405, {"error": "metodo no permitido"})

    def do_PATCH(self):
        return self._proxy() if self.path.startswith("/api/") else self._json(405, {"error": "metodo no permitido"})

    def do_DELETE(self):
        return self._proxy() if self.path.startswith("/api/") else self._json(405, {"error": "metodo no permitido"})


def asegurar_clave_admin():
    """La primera vez crea .env con una clave de admin al azar (no se versiona) y dice donde quedo."""
    archivo = RAIZ / ".env"
    texto = archivo.read_text(encoding="utf-8") if archivo.exists() else ""
    if any(l.strip().startswith("DEMO_ADMIN_CLAVE=") and l.split("=", 1)[1].strip() for l in texto.splitlines()):
        return
    lineas = [l for l in texto.splitlines() if not l.strip().startswith("DEMO_ADMIN_CLAVE=")]
    if not any(l.strip().startswith("DEMO_ADMIN_USUARIO=") for l in lineas):
        lineas.append("DEMO_ADMIN_USUARIO=admin")
    lineas.append(f"DEMO_ADMIN_CLAVE={secrets.token_urlsafe(9)}")
    archivo.write_text("\n".join(lineas) + "\n", encoding="utf-8")
    print(f"Se creo la clave de admin de la demo en {archivo} (DEMO_ADMIN_CLAVE).")


def main():
    asegurar_clave_admin()
    p = argparse.ArgumentParser(description="Demo en vivo del Fixture 2030")
    p.add_argument("--puerto", type=int, default=8080)
    p.add_argument("--api", default="http://127.0.0.1:8000", help="URL de la API del Hito 10")
    p.add_argument("--prometheus", default="http://127.0.0.1:9090", help="URL de Prometheus (Hito 13)")
    p.add_argument("--grafana", default="http://127.0.0.1:3001",
                   help="URL de Grafana (Hito 13). 3001 con monitoreo/iniciar_monitoreo_demo.sh; 3000 con el script del Hito 13")
    args = p.parse_args()
    Manejador.api_url = args.api.rstrip("/")
    Manejador.prometheus_url = args.prometheus.rstrip("/")
    Manejador.grafana_url = args.grafana.rstrip("/")
    try:
        import simulador
        Manejador.sim = simulador.Simulador(Manejador.api_url)
    except Exception as e:  # noqa: BLE001
        Manejador.sim_error = f"{e.__class__.__name__}: {e}"
        print(f"AVISO: el simulador de partidos no esta disponible ({Manejador.sim_error}).")
    if Manejador.sim and not Manejador.sim.token_carga:
        print("AVISO: falta API_TOKEN_CARGA en el .env del Hito 10: el simulador no va a poder escribir (ver su .env.example).")
    if not shutil.which("docker"):
        print("AVISO: docker no esta en el PATH; los botones de control no van a andar.")
    servidor = ThreadingHTTPServer(("127.0.0.1", args.puerto), Manejador)
    print(f"Demo en http://localhost:{args.puerto}  (API: {Manejador.api_url})  Ctrl+C para cortar")
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
