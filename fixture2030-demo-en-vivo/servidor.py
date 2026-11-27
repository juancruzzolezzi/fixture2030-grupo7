# -*- coding: utf-8 -*-
"""
Demo en vivo del Fixture 2030 (Grupo 7): servidor de la pantalla Demo.

Solo libreria estandar de Python (no hace falta venv). Escucha solo en 127.0.0.1.

  /              la pagina (carpeta web/): una sola pantalla para proyectar
  /api/...       lecturas (GET) a la API del Hito 10. Un 404 esperado (partido sin cargar, cache
                 vencida) vuelve como 200 con el status real en X-Demo-Status, para no ensuciar la
                 consola del navegador; la pagina muestra el status real.
  /prom/...      consultas de solo lectura a Prometheus (salud y metricas del sistema)
  /control/sim   el simulador de partidos (simulador.py): siembra y juega un partido escribiendo en
                 las seis bases por las rutas /carga de la API. Las acciones piden sesion de admin
                 (vive en Redis, por la API). Token de carga: API_TOKEN_CARGA del .env del Hito 10.

Uso:  py servidor.py                (Windows; puerto 8080. En Linux/Mac: python3 servidor.py)
      py servidor.py --puerto 8090 --api http://127.0.0.1:8000
"""

import argparse
import http.cookies
import json
import mimetypes
import secrets
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

RAIZ = Path(__file__).resolve().parent
WEB = RAIZ / "web"
PROM_PERMITIDO = ("/api/v1/query?",)
COOKIE_ADMIN = "fx_admin"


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
        if self.path.startswith(("/control/sim/sembrar", "/control/sim/jugar", "/control/sim/reiniciar",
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
        # La pagina pide la respuesta "envuelta": un 404 esperado (partido sin cargar, cache vencida) vuelve
        # como 200 con el status real en X-Demo-Status. Asi la consola del navegador no se llena de errores
        # que no lo son; la pagina muestra el status real.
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
        """Solo lectura: consultas instantaneas de PromQL."""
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
            # Para los enlaces de la barra de arriba (Grafana y Prometheus).
            return self._json(200, {"grafana": self.grafana_url.replace("127.0.0.1", "localhost"),
                                    "prometheus": self.prometheus_url.replace("127.0.0.1", "localhost")})
        if self.path.startswith(("/control/sim/", "/control/admin/")):
            return self._sim_get()
        return self._estatico()

    def do_POST(self):
        # La pagina no escribe en la API directamente: solo el simulador (por las rutas /carga).
        if self.path.startswith(("/control/sim/", "/control/admin/")):
            return self._sim_post()
        return self._json(405, {"error": "metodo no permitido"})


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
                   help="URL de Grafana (Hito 13), para el enlace de la barra. 3001 con monitoreo/iniciar_monitoreo_demo.sh")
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
    servidor = ThreadingHTTPServer(("127.0.0.1", args.puerto), Manejador)
    print(f"Demo en http://localhost:{args.puerto}  (API: {Manejador.api_url})  Ctrl+C para cortar")
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
