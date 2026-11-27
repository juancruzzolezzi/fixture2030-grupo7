# -*- coding: utf-8 -*-
"""
Simulador de partidos para la demo en vivo del Fixture 2030 (Grupo 7).

Hace de "sistema de carga" del torneo: siembra un partido del fixture y lo juega minuto a
minuto. Todo pasa por la API del Hito 10: las lecturas por sus rutas de siempre y las
escrituras por las rutas /carga (solo admin, header X-Token-Carga), que terminan cada una en
el adaptador de UNA base. La pagina lee lo mismo de vuelta por la API.

  dato                              base       ruta de la API
  planteles y ranking (lectura)     MongoDB    GET /equipos/{c} y /equipos/{c}/jugadores
  partido, sede y convocados        Neo4j      PUT /carga/partidos/{c} y .../convocados
  eventos (gol, tarjeta, cambio)    Neo4j      PUT /carga/partidos/{c}/eventos/{evento}
  objeto partido y sus eventos      IRIS       PUT /carga/partidos/{c}/entidad-compleja y POST .../eventos
  estado del partido                IRIS       PATCH /partidos/{c}/estado (la ruta publica de siempre)
  estadisticas por minuto           InfluxDB   POST /carga/partidos/{c}/estadisticas
  comentarios de los hinchas        Cassandra  POST /partidos/{c}/comentarios (la ruta publica de siempre)
  marcador en vivo y sesiones       Redis      PUT /carga/partidos/{c}/cache y /carga/sesiones/...
  estadisticas de los jugadores     MongoDB    POST /carga/jugadores/estadisticas ($inc, al final)

Como todo pasa por la API, cada escritura queda tambien en sus metricas (Prometheus/Grafana).

Volumen (masivo.py): comentarios de hinchas de LATAM a la tasa del pico proyectado en el Hito 6
(hasta ~300/s reales en un gol, configurable x3 y x10), estadisticas de a un segundo por equipo y
audiencia de a un segundo por region (Hito 8): unos 80.000 puntos de InfluxDB por partido.

El guion de cada partido sale de una semilla fija: el mismo partido se juega siempre igual.
Sirve para ensayar, y explica por que InfluxDB no necesita borrar nada al reiniciar: mismo
punto (medicion + tags + timestamp) = se pisa con el mismo valor.

Solo libreria estandar. El token de carga se lee del .env del Hito 10 (API_TOKEN_CARGA).
"""

import hmac
import json
import math
import os
import random
import secrets
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import masivo

RAIZ = Path(__file__).resolve().parent
H10 = RAIZ.parent / "fixture2030-hito-10-api-integrada"
ARCHIVO_ESTADO = RAIZ / ".simulaciones.json"  # lo que se sumo en Mongo, para poder restarlo al reiniciar


def leer_env(archivo: Path) -> dict:
    datos = {}
    if archivo.exists():
        for linea in archivo.read_text(encoding="utf-8").splitlines():
            linea = linea.strip()
            if linea and not linea.startswith("#") and "=" in linea:
                clave, valor = linea.split("=", 1)
                datos[clave.strip()] = valor.strip().strip('"').strip("'")
    return datos


DEMO_ENV = leer_env(RAIZ / ".env")


def token_de_carga() -> str:
    """El mismo API_TOKEN_CARGA que usa la API (su .env, que no se versiona)."""
    return os.environ.get("API_TOKEN_CARGA") or leer_env(H10 / ".env").get("API_TOKEN_CARGA", "")

# --- El fixture ------------------------------------------------------------------------

SEDES = {
    "MVD": {"nombre": "Estadio Centenario", "ciudad": "Montevideo", "pais": "Uruguay", "utc": -3},
    "BUE": {"nombre": "Estadio Monumental", "ciudad": "Buenos Aires", "pais": "Argentina", "utc": -3},
    "ASU": {"nombre": "Estadio Defensores del Chaco", "ciudad": "Asunción", "pais": "Paraguay", "utc": -3},
    "MAD": {"nombre": "Estadio Santiago Bernabéu", "ciudad": "Madrid", "pais": "España", "utc": 2},
    "SEV": {"nombre": "Estadio La Cartuja", "ciudad": "Sevilla", "pais": "España", "utc": 2},
    "LIS": {"nombre": "Estádio da Luz", "ciudad": "Lisboa", "pais": "Portugal", "utc": 1},
    "CAS": {"nombre": "Gran Estadio Hassan II", "ciudad": "Casablanca", "pais": "Marruecos", "utc": 1},
}
EQUIPOS = {
    "URU": "Uruguay", "ARG": "Argentina", "ESP": "España", "COL": "Colombia", "PAR": "Paraguay", "JAP": "Japón",
    "POR": "Portugal", "SEN": "Senegal", "MAR": "Marruecos", "MEX": "México", "BRA": "Brasil", "ALE": "Alemania",
}
# F2030-001 y F2030-006 son los partidos de laboratorio del Hito 10 (los usan los flujos de la demo):
# se muestran en el fixture pero no se simulan. Los F2030-1xx son de la demo y se pueden reiniciar.
FIXTURE = [
    # Grupo A (con los dos partidos de laboratorio)
    {"codigo": "F2030-001", "grupo": "A", "hora_local": "2030-06-13 20:00", "sede": "MVD", "local": "URU", "visitante": "ARG", "laboratorio": True},
    {"codigo": "F2030-101", "grupo": "A", "hora_local": "2030-06-14 20:00", "sede": "MVD", "local": "URU", "visitante": "COL"},
    {"codigo": "F2030-006", "grupo": "A", "hora_local": "2030-06-18 15:00", "sede": "BUE", "local": "ARG", "visitante": "ESP", "laboratorio": True},
    {"codigo": "F2030-106", "grupo": "A", "hora_local": "2030-06-19 21:00", "sede": "MAD", "local": "ESP", "visitante": "COL"},
    # Grupo B
    {"codigo": "F2030-102", "grupo": "B", "hora_local": "2030-06-14 17:00", "sede": "ASU", "local": "PAR", "visitante": "JAP"},
    {"codigo": "F2030-103", "grupo": "B", "hora_local": "2030-06-15 20:00", "sede": "LIS", "local": "POR", "visitante": "SEN"},
    {"codigo": "F2030-107", "grupo": "B", "hora_local": "2030-06-19 17:00", "sede": "ASU", "local": "PAR", "visitante": "SEN"},
    {"codigo": "F2030-108", "grupo": "B", "hora_local": "2030-06-20 20:00", "sede": "LIS", "local": "POR", "visitante": "JAP"},
    # Grupo C
    {"codigo": "F2030-104", "grupo": "C", "hora_local": "2030-06-15 22:00", "sede": "CAS", "local": "MAR", "visitante": "MEX"},
    {"codigo": "F2030-105", "grupo": "C", "hora_local": "2030-06-16 21:00", "sede": "SEV", "local": "BRA", "visitante": "ALE"},
    {"codigo": "F2030-109", "grupo": "C", "hora_local": "2030-06-20 22:00", "sede": "CAS", "local": "MAR", "visitante": "ALE"},
    {"codigo": "F2030-110", "grupo": "C", "hora_local": "2030-06-21 21:00", "sede": "SEV", "local": "BRA", "visitante": "MEX"},
]
# Personas sinteticas (no representan a nadie real), igual que los jugadores del Hito 4.
ARBITROS = [("Paula Benítez", "CHI"), ("Henrik Dahl", "SUE"), ("Amadou Diallo", "MAL"), ("Kenji Mori", "JAP"),
            ("Laura Conti", "ITA"), ("Omar Haddad", "EGI"), ("Sofía Navarro", "PER"), ("Tomasz Nowak", "POL")]
PESO_GOL = {"Delantero": 6, "Mediocampista": 3, "Defensor": 1, "Arquero": 0}
ORDEN_TIPO = {"Gol": 0, "Amarilla": 1, "Roja": 2, "Sustitucion": 3}
BASES = ("mongodb", "neo4j", "cassandra", "redis", "influxdb", "iris")


def buscar(codigo: str) -> dict | None:
    return next((p for p in FIXTURE if p["codigo"] == codigo), None)


def kickoff_utc(p: dict) -> datetime:
    local = datetime.strptime(p["hora_local"], "%Y-%m-%d %H:%M")
    return (local - timedelta(hours=SEDES[p["sede"]]["utc"])).replace(tzinfo=timezone.utc)


def instante(ko: datetime, minuto: int) -> datetime:
    """Hora real de un minuto de juego: 15 minutos de entretiempo despues del 45."""
    return ko + timedelta(minutes=minuto if minuto <= 45 else minuto + 15)


def bloque(t: datetime) -> str:
    """bloque_horario de Cassandra (Hito 6): AAAAMMDDHHmm en UTC, de a 5 minutos."""
    return t.replace(minute=t.minute - t.minute % 5, second=0, microsecond=0).strftime("%Y%m%d%H%M")


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _poisson(rng: random.Random, lam: float) -> int:
    limite, k, prod = math.exp(-lam), 0, rng.random()
    while prod > limite:
        k += 1
        prod *= rng.random()
    return k


def _acotar(v, lo, hi):
    return max(lo, min(hi, v))


# --- El guion del partido (deterministico) ------------------------------------------------

def armar_guion(p: dict, planteles: dict, ranking: dict) -> dict:
    rng = random.Random(f"{p['codigo']}|guion|v1")
    A, B = p["local"], p["visitante"]
    titulares, banco = {}, {}
    for eq in (A, B):
        jug = planteles[eq]
        pos = {x: [j for j in jug if j["posicion"] == x] for x in PESO_GOL}
        elegidos = pos["Arquero"][:1]
        for x, n in (("Defensor", 4), ("Mediocampista", 4), ("Delantero", 2)):
            elegidos += rng.sample(pos[x], min(n, len(pos[x])))
        resto = [j for j in jug if j not in elegidos]
        while len(elegidos) < 11 and resto:
            elegidos.append(resto.pop(0))
        titulares[eq], banco[eq] = elegidos, [j for j in jug if j not in elegidos]

    dif = _acotar((ranking[B] - ranking[A]) / 25, -2.0, 2.0)  # ranking FIFA: 1 es el mejor
    lam = {A: _acotar(1.45 + 0.35 * dif, 0.35, 3.0), B: _acotar(1.15 - 0.35 * dif, 0.35, 3.0)}
    fin = 90 + rng.randint(2, 6)

    huecos = []
    for eq in (A, B):
        huecos += [(rng.randint(1, fin), "Gol", eq) for _ in range(min(5, _poisson(rng, lam[eq])))]
        huecos += [(m, "Sustitucion", eq) for m in sorted(rng.sample(range(56, 87), 3))]
    huecos += [(rng.randint(4, fin), "Amarilla", rng.choice((A, B))) for _ in range(rng.randint(2, 6))]
    if rng.random() < 0.15:
        huecos.append((rng.randint(30, 88), "Roja", rng.choice((A, B))))
    huecos.sort(key=lambda x: (x[0], ORDEN_TIPO[x[1]]))

    en_cancha = {eq: list(titulares[eq]) for eq in (A, B)}
    jugaron = {j["codigo"] for eq in (A, B) for j in titulares[eq]}
    amonestados, eventos = set(), []
    for minuto, tipo, eq in huecos:
        campo = [j for j in en_cancha[eq] if j["posicion"] != "Arquero"]
        ev = {"minuto": minuto, "tipo": tipo, "equipo": eq}
        if tipo == "Gol":
            ev["jugador"] = rng.choices(campo, weights=[PESO_GOL[j["posicion"]] for j in campo])[0]
        elif tipo == "Sustitucion":
            entran = [j for j in banco[eq] if j["posicion"] != "Arquero"]
            if not campo or not entran:
                continue
            sale, entra = rng.choice(campo), rng.choice(entran)
            en_cancha[eq].remove(sale)
            en_cancha[eq].append(entra)
            banco[eq].remove(entra)
            jugaron.add(entra["codigo"])
            ev["jugador"], ev["sale"] = entra, sale
        elif tipo == "Amarilla":
            candidatos = [j for j in campo if j["codigo"] not in amonestados]
            if not candidatos:
                continue
            ev["jugador"] = rng.choice(candidatos)
            amonestados.add(ev["jugador"]["codigo"])
        else:  # Roja
            ev["jugador"] = rng.choice(campo)
            en_cancha[eq].remove(ev["jugador"])
        eventos.append(ev)
    for n, ev in enumerate(eventos, 1):
        ev["codigo"] = f"EVT-{p['codigo']}-{n:02d}"

    # Estadisticas por minuto: posesion del minuto (muestra: se agrega con AVG), pases y tiros acumulados (MAX).
    base_a = _acotar(50 + (ranking[B] - ranking[A]) * 0.15, 36, 64)
    pases, tiros = {A: 0, B: 0}, {A: 0, B: 0}
    estadisticas = {}
    for m in range(1, fin + 1):
        rojas = {eq: sum(1 for e in eventos if e["tipo"] == "Roja" and e["equipo"] == eq and e["minuto"] <= m) for eq in (A, B)}
        share = _acotar(base_a + 6 * (rojas[B] - rojas[A]) + rng.gauss(0, 5), 25, 75)  # posesion de ese minuto
        for eq, sh in ((A, share), (B, 100 - share)):
            pases[eq] += round(sh / 100 * rng.uniform(8, 12))
            goles = sum(1 for e in eventos if e["tipo"] == "Gol" and e["equipo"] == eq and e["minuto"] == m)
            tiros[eq] += goles + (1 if rng.random() < 0.05 + 0.12 * sh / 100 else 0)
        pos_a = round(share, 1)
        estadisticas[m] = {A: {"posesion_pct": pos_a, "pases_completados": pases[A], "tiros": tiros[A]},
                           B: {"posesion_pct": round(100 - pos_a, 1), "pases_completados": pases[B], "tiros": tiros[B]}}

    arbitros = [a for a in ARBITROS if a[1] not in (A, B)]
    return {"titulares": titulares, "jugaron": sorted(jugaron), "fin": fin, "eventos": eventos, "estadisticas": estadisticas,
            "arbitro": rng.choice(arbitros)}


# --- El simulador ---------------------------------------------------------------------------

class _Cortado(Exception):
    pass


class ErrorApi(Exception):
    def __init__(self, status: int, mensaje: str):
        super().__init__(f"{status} · {mensaje}" if status else mensaje)
        self.status = status


class Simulador:
    def __init__(self, api_url: str):
        self.api_url = api_url.rstrip("/")
        self.lock = threading.RLock()
        self.log, self.seq = [], 0
        self.partido, self.guion, self.fase = None, None, "libre"
        self.minuto, self.marcador, self.jugados = 0, {}, []
        self.seg_por_minuto = 1.0
        self.hilo = None
        self.cortar = threading.Event()
        self.en_marcha = threading.Event()
        self.en_marcha.set()
        self.contadores = {b: 0 for b in BASES}
        self.bloques = {}
        self.intensidad = 1
        self.volumen = self._volumen_vacio()
        self.hinchas_usados = set()
        self.hinchada = None
        self.corrida = uuid.uuid4().hex[:8]
        self._local = threading.local()  # status de la ultima llamada, por hilo (para el registro)
        self.admin_usuario = DEMO_ENV.get("DEMO_ADMIN_USUARIO", "admin")
        self.admin_clave = DEMO_ENV.get("DEMO_ADMIN_CLAVE", "")

    @property
    def token_carga(self) -> str:
        return token_de_carga()

    # --- La API (unico camino a las bases) ---

    def _api(self, metodo: str, ruta: str, cuerpo=None, carga: bool = False, params: dict | None = None, aceptar=()):
        url = self.api_url + ruta + ("?" + urllib.parse.urlencode(params) if params else "")
        datos = json.dumps(cuerpo, ensure_ascii=False).encode("utf-8") if cuerpo is not None else None
        pedido = urllib.request.Request(url, data=datos, method=metodo)
        if datos is not None:
            pedido.add_header("Content-Type", "application/json")
        if carga:
            pedido.add_header("X-Token-Carga", self.token_carga)
        try:
            with urllib.request.urlopen(pedido, timeout=10) as r:
                status, crudo = r.status, r.read()
        except urllib.error.HTTPError as e:
            status, crudo = e.code, e.read()
        except (urllib.error.URLError, socket.timeout, ConnectionError) as e:
            self._local.status = 0
            raise ErrorApi(0, f"la API no responde en {self.api_url} ({e.__class__.__name__})") from e
        self._local.status = status
        try:
            respuesta = json.loads(crudo) if crudo else None
        except ValueError:
            respuesta = None
        if status >= 400 and status not in aceptar:
            error = (respuesta or {}).get("error") if isinstance(respuesta, dict) else None
            raise ErrorApi(status, f"{error['tipo']}: {error['mensaje']}" if error else str(crudo[:150]))
        return respuesta

    # --- Registro de cada escritura ---

    @staticmethod
    def _volumen_vacio() -> dict:
        return {"comentarios": 0, "puntos_influx": 0, "sesiones": 0, "por_pais": {}, "historial": [],
                "objetivo_s": 0, "logrado_s": 0, "capacidad_s": 0, "pico_logrado_s": 0}

    def _anotar(self, base, accion, detalle, ms=None, ok=True, error=None, via="api", status=None, filas=1):
        with self.lock:
            self.seq += 1
            self.log.append({"seq": self.seq, "hora": datetime.now().strftime("%H:%M:%S"), "minuto": self.minuto,
                             "fase": self.fase, "base": base, "accion": accion, "detalle": detalle,
                             "ms": None if ms is None else round(ms, 1), "ok": ok, "error": error, "via": via, "status": status,
                             "filas": filas})
            del self.log[:-600]
            if ok and base in self.contadores and via != "lectura":
                self.contadores[base] += filas  # filas escritas, no requests

    def _op(self, base, accion, detalle, fn, via="api", filas=1):
        self._local.status = None
        inicio = time.perf_counter()
        try:
            resultado = fn()
        except _Cortado:
            raise
        except Exception as exc:  # noqa: BLE001  una base caida no corta el partido: se anota y se sigue
            self._anotar(base, accion, detalle, (time.perf_counter() - inicio) * 1000, False,
                         str(exc)[:220] if isinstance(exc, ErrorApi) else f"{exc.__class__.__name__}: {str(exc)[:180]}",
                         via, self._local.status, filas)
            return None
        self._anotar(base, accion, detalle, (time.perf_counter() - inicio) * 1000, True, None, via, self._local.status, filas)
        return True if resultado is None else resultado

    # --- Estado para la pagina ---

    def fixture(self) -> list:
        salida = []
        for p in sorted(FIXTURE, key=kickoff_utc):
            sede = SEDES[p["sede"]]
            salida.append({**p, "local_nombre": EQUIPOS[p["local"]], "visitante_nombre": EQUIPOS[p["visitante"]],
                           "estadio": sede["nombre"], "ciudad": sede["ciudad"], "pais": sede["pais"],
                           "kickoff_utc": iso(kickoff_utc(p)), "laboratorio": bool(p.get("laboratorio")),
                           "simulando": self.partido is not None and self.partido["codigo"] == p["codigo"] and self.fase != "libre"})
        return salida

    def fixture_de(self, p: dict) -> dict:
        return next(x for x in self.fixture() if x["codigo"] == p["codigo"])

    def estado(self, desde: int = 0) -> dict:
        with self.lock:
            p = self.partido
            ko = kickoff_utc(p) if p else None
            ahora = instante(ko, max(self.minuto, 0)) if p else None
            return {
                "partido": self.fixture_de(p) if p else None,
                "fase": self.fase, "minuto": self.minuto, "fin": self.guion["fin"] if self.guion else None,
                "marcador": self.marcador, "eventos": self.jugados, "seg_por_minuto": self.seg_por_minuto,
                "en_marcha": self.en_marcha.is_set(), "ocupado": bool(self.hilo and self.hilo.is_alive()),
                "kickoff_utc": iso(ko) if ko else None, "instante": iso(ahora) if ahora else None,
                "bloque_actual": bloque(ahora) if ahora else None, "bloques": self.bloques,
                "contadores": self.contadores, "intensidad": self.intensidad, "intensidades": masivo.INTENSIDADES,
                "volumen": {**self.volumen, "historial": self.volumen["historial"][-100:]},
                "region": {"nombre": masivo.REGION, "paises": [{"codigo": x[0], "nombre": x[1], "idioma": x[2]} for x in masivo.PAISES]},
                "hincha_ejemplo": self.volumen.get("hincha_ejemplo"),
                "arbitro": self.guion["arbitro"][0] if self.guion else None,
                "log": [x for x in self.log if x["seq"] > desde], "ultimo": self.seq,
            }

    # --- Acciones (cada una corre en un hilo aparte: la pagina ve el registro a medida que avanza) ---

    def _lanzar(self, nombre, fn, *args) -> tuple[bool, str]:
        with self.lock:
            if self.hilo and self.hilo.is_alive():
                return False, "El simulador está ocupado con otra acción."
            if not self.token_carga:
                return False, "Falta API_TOKEN_CARGA en el .env del Hito 10: sin eso la API no acepta escrituras."
            self.cortar.clear()
            self.en_marcha.set()

            def correr():
                try:
                    fn(*args)
                except _Cortado:
                    self._anotar("sim", "cortado", "La simulación se cortó a pedido.")
                except Exception as exc:  # noqa: BLE001
                    self.fase = "error"
                    self._anotar("sim", "error", f"{exc.__class__.__name__}: {exc}", ok=False)

            self.hilo = threading.Thread(target=correr, name=f"sim-{nombre}", daemon=True)
            self.hilo.start()
            return True, "ok"

    def _simulable(self, codigo):
        p = buscar(codigo)
        if not p:
            return None, "No existe ese partido en el fixture."
        if p.get("laboratorio"):
            return None, "Es un partido de laboratorio del Hito 10 (lo usan los flujos): no se simula."
        return p, None

    def sembrar(self, codigo):
        p, error = self._simulable(codigo)
        return (False, error) if error else self._lanzar("sembrar", self._sembrar, p)

    def jugar(self, codigo):
        p, error = self._simulable(codigo)
        if error:
            return False, error
        if self.partido and self.partido["codigo"] == codigo and self.fase == "finalizado":
            return False, "El partido ya terminó: reinicialo para volver a jugarlo."
        return self._lanzar("jugar", self._jugar, p)

    def reiniciar(self, codigo):
        p, error = self._simulable(codigo)
        if error:
            return False, error
        if self.hilo and self.hilo.is_alive():
            self.cortar.set()
            self.en_marcha.set()
            self.hilo.join(timeout=15)
        return self._lanzar("reiniciar", self._reiniciar, p)

    def pausar(self):
        self.en_marcha.clear()
        self._anotar("sim", "pausa", f"Pausa en el minuto {self.minuto}.")
        return True, "ok"

    def reanudar(self):
        self.en_marcha.set()
        self._anotar("sim", "sigue", f"Sigue desde el minuto {self.minuto}.")
        return True, "ok"

    def velocidad(self, segundos: float):
        self.seg_por_minuto = _acotar(float(segundos), 0.25, 5.0)
        return True, "ok"

    def fijar_intensidad(self, x: int):
        if x not in masivo.INTENSIDADES:
            return False, f"Intensidad invalida: {sorted(masivo.INTENSIDADES)}."
        self.intensidad = x
        self._anotar("sim", "intensidad", f"Intensidad de comentarios: {masivo.INTENSIDADES[x]}.")
        return True, "ok"

    def _dormir(self, segundos: float):
        fin = time.monotonic() + segundos
        while True:
            if self.cortar.is_set():
                raise _Cortado()
            if not self.en_marcha.is_set():
                time.sleep(0.1)
                fin += 0.1
                continue
            resto = fin - time.monotonic()
            if resto <= 0:
                return
            time.sleep(min(resto, 0.1))

    # --- Siembra ---

    def _preparar(self, p):
        with self.lock:
            self.partido, self.guion, self.minuto = p, None, 0
            self.marcador = {p["local"]: 0, p["visitante"]: 0}
            self.jugados, self.bloques = [], {}
            self.contadores = {b: 0 for b in BASES}
            self.volumen = self._volumen_vacio()
            self.hinchas_usados = set()
            self.hinchada = masivo.Hinchada(p["codigo"], (p["local"], p["visitante"]))

    def _sembrar(self, p):
        self._preparar(p)
        self.fase = "sembrando"
        A, B, M = p["local"], p["visitante"], p["codigo"]
        sede = SEDES[p["sede"]]
        ko = kickoff_utc(p)
        self._anotar("sim", "siembra", f"Siembra de {M}: {EQUIPOS[A]} vs {EQUIPOS[B]}, {sede['nombre']}.")
        self._limpiar(p)

        # MongoDB: el dato maestro (equipos y planteles) se lee, no se escribe.
        equipos = self._op("mongodb", "GET", f"GET /equipos/{A}   GET /equipos/{B}\n→ db.equipos.findOne({{_id: '{A}'}}) (por clave)",
                           lambda: {x: self._api("GET", f"/equipos/{x}") for x in (A, B)}, via="lectura")
        planteles = self._op("mongodb", "GET", f"GET /equipos/{A}/jugadores?tamanio_pagina=100   (y {B})\n"
                                               f"→ db.jugadores.find({{equipo_id: '{A}'}}) (indice equipo_id + posicion)",
                             lambda: {x: self._plantel(x) for x in (A, B)}, via="lectura")
        if not isinstance(equipos, dict) or not isinstance(planteles, dict) or not all(planteles.get(x) for x in (A, B)):
            self.fase = "error"
            self._anotar("sim", "error", "Sin planteles de MongoDB no se puede armar el partido.", ok=False)
            return
        self.guion = armar_guion(p, planteles, {x: equipos[x].get("ranking_fifa", 50) for x in (A, B)})
        self._anotar("sim", "guion", f"Guion armado con semilla fija: {len(self.guion['eventos'])} eventos, "
                                     f"{self.guion['fin']} minutos. Comentarios: hinchas de {masivo.REGION}, intensidad {masivo.INTENSIDADES[self.intensidad]}.")

        # Neo4j: el partido como nodo, conectado a su sede, a los dos equipos y a los convocados.
        alta = {"fecha": p["hora_local"][:10], "fase": "Fase de grupos", "grupo": p["grupo"],
                "sede": {"codigo": p["sede"], "nombre": sede["nombre"], "ciudad": sede["ciudad"], "pais": sede["pais"]},
                "equipo_a": {"codigo": A, "nombre": EQUIPOS[A], "confederacion": equipos[A].get("confederacion")},
                "equipo_b": {"codigo": B, "nombre": EQUIPOS[B], "confederacion": equipos[B].get("confederacion")}}
        self._op("neo4j", "PUT", f"PUT /carga/partidos/{M}\n→ MERGE (p:Partido {{codigo:'{M}'}})-[:SE_JUEGA_EN]->(:Sede {{codigo:'{p['sede']}'}})\n"
                                 f"  MERGE (:Equipo {{codigo:'{A}'}})-[:DISPUTA]->(p)<-[:DISPUTA]-(:Equipo {{codigo:'{B}'}})",
                 lambda: self._api("PUT", f"/carga/partidos/{M}", alta, carga=True))
        convocados = [{**j, "equipo": eq} for eq in (A, B) for j in planteles[eq]]
        self._op("neo4j", "PUT", f"PUT /carga/partidos/{M}/convocados   ({len(convocados)} jugadores leidos de MongoDB)\n"
                                 "→ UNWIND $jugadores MERGE (:Jugador {codigo})-[:PERTENECE_A]->(:Equipo)",
                 lambda: self._api("PUT", f"/carga/partidos/{M}/convocados", {"jugadores": convocados}, carga=True))

        # IRIS: el objeto Partido nace Pendiente (lo exige %OnBeforeSave), con su arbitro principal.
        arbitro = self.guion["arbitro"]
        iris_ok = self._op("iris", "PUT", f"PUT /carga/partidos/{M}/entidad-compleja\n"
                                          f"→ Fixture.ApiSupport.CrearPartidoCarga: %New(), Arbitro <{arbitro[0]}, Principal>, "
                                          "%Save() → nace Pendiente",
                           lambda: self._api("PUT", f"/carga/partidos/{M}/entidad-compleja",
                                             {"sede": sede["ciudad"], "local": A, "visitante": B, "fecha": ko.strftime("%Y-%m-%d %H:%M:%S"),
                                              "arbitro": {"nombre": arbitro[0], "nacionalidad": arbitro[1]}}, carga=True))

        # Redis: la cache del partido. Las sesiones de los hinchas se crean cuando comentan (en lote).
        self._cache("Pendiente")

        # Cassandra: la previa, en el bloque de 5 minutos de 20 minutos antes del pitazo.
        rng = random.Random(f"{M}|previa|{self.intensidad}")
        self._comentarios("previa", 0, ko - timedelta(minutes=20), 60 * self.intensidad * self.seg_por_minuto, rng)
        self.fase = "sembrado"
        self._anotar("sim", "listo", f"{M} sembrado. Estado en IRIS: Pendiente." if iris_ok
                     else f"{M} sembrado, pero IRIS no lo registró (ver el error en el panel de IRIS).", ok=bool(iris_ok))

    def _plantel(self, equipo: str) -> list[dict]:
        items = self._api("GET", f"/equipos/{equipo}/jugadores", params={"tamanio_pagina": 100})["items"]
        return sorted(({"codigo": j["_id"], "nombre": j["nombre"], "apellido": j["apellido"], "dorsal": j["dorsal"],
                        "posicion": j["posicion"]} for j in items), key=lambda j: j["dorsal"])

    def _cache(self, estado):
        p, A, B = self.partido, self.partido["local"], self.partido["visitante"]
        valor = json.dumps({"codigo": p["codigo"], "equipo_a": A, "equipo_b": B, "estado": estado, "minuto": self.minuto,
                            "goles_a": self.marcador[A], "goles_b": self.marcador[B],
                            "actualizado": datetime.now(timezone.utc).strftime("%H:%M:%S")}, ensure_ascii=False)
        self._op("redis", "PUT", f"PUT /carga/partidos/{p['codigo']}/cache   {{ttl_s: 60}}\n"
                                 f"→ SET fixture2030:cache:partido:{p['codigo']} '{valor}' EX 60",
                 lambda: self._api("PUT", f"/carga/partidos/{p['codigo']}/cache", {"contenido": valor, "ttl_s": 60}, carga=True))

    def _comentarios(self, momento: str, minuto: int, cuando: datetime, cantidad: float, rng: random.Random, evento: dict | None = None):
        """Un pico de comentarios de la region (LATAM): se generan y se escriben en lotes de hasta 1000 por
        request, en la particion (partido, bloque de 5 min) de ese momento. Despues, las sesiones de los
        hinchas que comentaron, en un solo pipeline de Redis. Mide cuanto tardo para comparar con el objetivo."""
        p = self.partido
        M, A, B = p["codigo"], p["local"], p["visitante"]
        n = max(1, round(cantidad))
        b = bloque(cuando)
        sede = SEDES[p["sede"]]
        marcador = f"{A} {self.marcador[A]}-{self.marcador[B]} {B}"
        filas, usuarios, por_pais = [], {}, {}
        for i in range(n):
            u = self.hinchada.usuario(rng)
            idioma = u["idioma"]
            preferido = A if u["pais"] == A else B if u["pais"] == B else rng.choice((A, B))
            datos = {"equipo": masivo.nombre_equipo(EQUIPOS[evento["equipo"] if evento else preferido], idioma),
                     "pais": u["pais_nombre"], "ciudad": sede["ciudad"], "grupo": p["grupo"], "marcador": marcador, "minuto": minuto,
                     "jugador": f"{evento['jugador']['nombre']} {evento['jugador']['apellido']}" if evento else ""}
            clave = evento["tipo"] if evento and rng.random() < 0.7 else momento
            filas.append({"usuario_id": u["usuario_id"], "usuario_nombre": u["usuario_nombre"],
                          "contenido": masivo.texto(clave, idioma, rng, **datos),
                          "clave_idempotencia": f"{self.corrida}-{minuto}-{momento}-{i}"})
            usuarios[u["usuario_id"]] = True
            por_pais[u["pais"]] = por_pais.get(u["pais"], 0) + 1
        inicio = time.perf_counter()
        escritos = 0
        for k in range(0, n, masivo.LOTE_MAXIMO):
            lote = filas[k:k + masivo.LOTE_MAXIMO]
            r = self._op("cassandra", f"POST lote ×{len(lote)}",
                         f"POST /partidos/{M}/comentarios/lote?bloque_horario={b}   ({len(lote)} comentarios de {masivo.REGION}, "
                         f"{len({f['usuario_id'] for f in lote})} hinchas)\n"
                         f"→ INSERT preparado × {len(lote)} en comentarios_por_bloque, particion ('{M}', '{b}'), "
                         f"y × {len(lote)} en comentarios_por_usuario (execute_concurrent, 64 en vuelo)\n"
                         f"«{lote[0]['contenido']}» — {lote[0]['usuario_nombre']}",
                         lambda lote=lote: self._api("POST", f"/carga/partidos/{M}/comentarios/lote", {"comentarios": lote},
                                                     params={"bloque_horario": b}, carga=True), filas=len(lote))
            if r:
                escritos += r.get("en_comentarios_por_bloque", 0)
        segundos = time.perf_counter() - inicio
        lista = list(usuarios)
        self._op("redis", f"POST lote ×{len(lista)}",
                 f"POST /carga/sesiones/actividad   ({len(lista)} hinchas)\n"
                 "→ pipeline: HSETNX rol fan · HINCRBY paginas_vistas 1 · HSET ultimo_acceso · EXPIRE 1800 (por hincha)",
                 lambda: self._api("POST", "/carga/sesiones/actividad", {"usuarios": lista, "rol": "fan"}, carga=True), filas=len(lista))
        with self.lock:
            nuevos = [u for u in lista if u not in self.hinchas_usados]
            self.hinchas_usados.update(nuevos)
            v = self.volumen
            v["comentarios"] += escritos
            v["sesiones"] = len(self.hinchas_usados)
            for pais, c in por_pais.items():
                v["por_pais"][pais] = v["por_pais"].get(pais, 0) + c
            objetivo = n / max(self.seg_por_minuto, 0.001)
            v["objetivo_s"] = round(objetivo)
            v["capacidad_s"] = round(escritos / segundos) if segundos > 0 else 0
            # Lo logrado por segundo real: si escribir tardo mas que el minuto, el minuto se estira.
            v["logrado_s"] = round(escritos / max(segundos, self.seg_por_minuto))
            v["pico_logrado_s"] = max(v["pico_logrado_s"], v["logrado_s"])
            v["historial"].append({"minuto": minuto, "momento": momento, "objetivo": v["objetivo_s"], "logrado": v["logrado_s"],
                                   "escritos": escritos, "ms": round(segundos * 1000)})
            v["hincha_ejemplo"] = filas[0]["usuario_id"]
            v["hinchas_recientes"] = lista[:6]  # para mostrar algunas sesiones de Redis
            self.bloques[b] = self.bloques.get(b, 0) + escritos

    # --- El partido ---

    def _jugar(self, p):
        if not (self.partido and self.partido["codigo"] == p["codigo"] and self.fase == "sembrado"):
            self._sembrar(p)
            if self.fase != "sembrado":
                return
            self._dormir(1.5)
        M, A, B = p["codigo"], p["local"], p["visitante"]
        ko = kickoff_utc(p)
        g = self.guion
        self.fase = "jugando"
        self._anotar("sim", "pitazo", f"¡Arranca {EQUIPOS[A]} vs {EQUIPOS[B]}! Un minuto de juego = {self.seg_por_minuto:g} s.")
        self._op("iris", "PATCH", f"PATCH /partidos/{M}/estado  {{\"nuevo_estado\": \"EnJuego\"}}\n"
                                  "→ Partido.CambiarEstado(\"EnJuego\"): Pendiente → EnJuego",
                 lambda: self._api("PATCH", f"/partidos/{M}/estado", {"nuevo_estado": "EnJuego"}))
        self._cache("EnJuego")

        ultimo_gol = None
        for m in range(1, g["fin"] + 1):
            inicio = time.monotonic()
            if m == 46:
                self.fase = "entretiempo"
                self._cache("Entretiempo")
                rng = random.Random(f"{M}|entretiempo|{self.intensidad}")
                self._comentarios("entretiempo", 45, instante(ko, 45) + timedelta(minutes=7), 150 * self.intensidad * self.seg_por_minuto, rng)
                self._dormir(max(2.0, 4 * self.seg_por_minuto))
                self.fase = "jugando"
                inicio = time.monotonic()
            with self.lock:
                self.minuto = m
            t = instante(ko, m)
            rng = random.Random(f"{M}|{m}|{self.intensidad}")
            eventos_m = [e for e in g["eventos"] if e["minuto"] == m]
            if any(e["tipo"] == "Gol" for e in eventos_m):
                ultimo_gol = m

            # InfluxDB: los 60 segundos del minuto. Estadisticas (2 equipos) y audiencia (12 regiones), de a un segundo.
            self._influx_minuto(m, t, ultimo_gol, rng)

            for ev in eventos_m:
                self._evento(ev)
            # Cassandra + Redis: los comentarios de LATAM de ese minuto, a la tasa del momento (pico en un gol).
            tasa = masivo.tasa_comentarios(m, g["eventos"], rng) * self.intensidad
            evento = next((e for e in eventos_m if e["tipo"] in ("Gol", "Roja")), eventos_m[0] if eventos_m else None)
            self._comentarios("juego", m, t, tasa * self.seg_por_minuto, rng, evento)
            self._cache("EnJuego")
            self._dormir(max(0.0, self.seg_por_minuto - (time.monotonic() - inicio)))

        # Final: estado en IRIS, cache, saludo de los hinchas y estadisticas en Mongo.
        self._op("iris", "PATCH", f"PATCH /partidos/{M}/estado  {{\"nuevo_estado\": \"Finalizado\"}}\n"
                                  "→ Partido.CambiarEstado(\"Finalizado\"): EnJuego → Finalizado",
                 lambda: self._api("PATCH", f"/partidos/{M}/estado", {"nuevo_estado": "Finalizado"}))
        self._cache("Finalizado")
        rng = random.Random(f"{M}|final|{self.intensidad}")
        self._comentarios("final", g["fin"], instante(ko, g["fin"]) + timedelta(minutes=3), 250 * self.intensidad * self.seg_por_minuto, rng)
        self._consolidar_mongo()
        self._guardar_hinchas()
        self.fase = "finalizado"
        self._anotar("sim", "final", f"Final: {A} {self.marcador[A]}-{self.marcador[B]} {B}.")

    def _influx_minuto(self, m: int, t: datetime, ultimo_gol, rng: random.Random):
        p, g = self.partido, self.guion
        M, A, B = p["codigo"], p["local"], p["visitante"]
        actual, previo = g["estadisticas"][m], g["estadisticas"].get(m - 1)
        inicio_min = t - timedelta(seconds=60)
        estad, aud = [], []
        tiro_en = {eq: rng.randrange(60) for eq in (A, B)}
        for sgd in range(60):
            ts = iso(inicio_min + timedelta(seconds=sgd))
            muestra_a = round(_acotar(actual[A]["posesion_pct"] + rng.gauss(0, 7), 5, 95), 1)
            for eq, pos in ((A, muestra_a), (B, round(100 - muestra_a, 1))):
                antes = previo[eq] if previo else {"pases_completados": 0, "tiros": 0}
                pases = antes["pases_completados"] + round((actual[eq]["pases_completados"] - antes["pases_completados"]) * (sgd + 1) / 60)
                tiros = actual[eq]["tiros"] if sgd >= tiro_en[eq] else antes["tiros"]
                estad.append({"equipo_id": eq, "sede": p["sede"], "time": ts, "posesion_pct": pos, "pases_completados": pases, "tiros": tiros})
            for region, usuarios in masivo.audiencia(m, sgd, (A, B), ultimo_gol, rng).items():
                aud.append({"region": region, "time": ts, "usuarios_conectados": usuarios})
        ej = estad[-2]
        r1 = self._op("influxdb", f"POST ×{len(estad)}",
                      f"POST /carga/partidos/{M}/estadisticas   ({len(estad)} puntos: 2 equipos × 60 s)\n→ write_lp (no_sync), p. ej.:\n"
                      f"estadisticas,partido_id={M},equipo_id={ej['equipo_id']},sede={ej['sede']} posesion_pct={ej['posesion_pct']},"
                      f"pases_completados={ej['pases_completados']}i,tiros={ej['tiros']}i",
                      lambda: self._api("POST", f"/carga/partidos/{M}/estadisticas", {"puntos": estad}, carga=True), filas=len(estad))
        r2 = self._op("influxdb", f"POST ×{len(aud)}",
                      f"POST /carga/partidos/{M}/audiencia   ({len(aud)} puntos: 12 regiones × 60 s)\n→ write_lp (no_sync), p. ej.:\n"
                      f"audiencia,partido_id={M},region=AMERICA_SUR usuarios_conectados={aud[-12]['usuarios_conectados']}i",
                      lambda: self._api("POST", f"/carga/partidos/{M}/audiencia", {"puntos": aud}, carga=True), filas=len(aud))
        with self.lock:
            self.volumen["puntos_influx"] += (len(estad) if r1 else 0) + (len(aud) if r2 else 0)

    def _evento(self, ev):
        M = self.partido["codigo"]
        j = ev["jugador"]
        quien = f"{j['nombre']} {j['apellido']}"
        cuerpo = {"tipo": ev["tipo"], "minuto": ev["minuto"], "jugador_codigo": j["codigo"],
                  "sale_codigo": ev["sale"]["codigo"] if ev.get("sale") else None}
        self._op("neo4j", f"PUT · {ev['tipo']}",
                 f"PUT /carga/partidos/{M}/eventos/{ev['codigo']}   {{{ev['tipo']}, {ev['minuto']}', {j['codigo']} {quien}}}\n"
                 f"→ MERGE (ev:Evento {{codigo:'{ev['codigo']}'}})-[:OCURRE_EN]->(:Partido {{codigo:'{M}'}})\n"
                 f"  MERGE (:Jugador {{codigo:'{j['codigo']}'}})-[:PROTAGONIZA]->(ev)",
                 lambda: self._api("PUT", f"/carga/partidos/{M}/eventos/{ev['codigo']}", cuerpo, carga=True))
        self._op("iris", f"POST · {ev['tipo']}",
                 f"POST /carga/partidos/{M}/entidad-compleja/eventos   {{{ev['tipo']}, {ev['minuto']}', {quien}}}\n"
                 "→ Fixture.ApiSupport.RegistrarEventoCarga: Evento hijo del Partido (%OnBeforeSave: no si esta Finalizado)",
                 lambda: self._api("POST", f"/carga/partidos/{M}/entidad-compleja/eventos",
                                   {"tipo": ev["tipo"], "minuto": ev["minuto"],
                                    "jugador": {"nombre": quien[:100], "nacionalidad": ev["equipo"], "numero": j["dorsal"],
                                                "posicion": j["posicion"]}}, carga=True))
        with self.lock:
            if ev["tipo"] == "Gol":
                self.marcador[ev["equipo"]] += 1
            self.jugados.append({"minuto": ev["minuto"], "tipo": ev["tipo"], "equipo": ev["equipo"], "codigo": ev["codigo"],
                                 "jugador": quien, "jugador_codigo": j["codigo"],
                                 "sale": f"{ev['sale']['nombre']} {ev['sale']['apellido']}" if ev.get("sale") else None})
        if ev["tipo"] == "Gol":
            self._cache("EnJuego")  # el marcador nuevo, sin esperar al refresco del minuto

    def _consolidar_mongo(self):
        g, M = self.guion, self.partido["codigo"]
        deltas = {c: {"partidos_jugados": 1} for c in g["jugaron"]}
        campo = {"Gol": "goles", "Amarilla": "tarjetas_amarillas", "Roja": "tarjetas_rojas"}
        for ev in g["eventos"]:
            if ev["tipo"] in campo:
                d = deltas.setdefault(ev["jugador"]["codigo"], {})
                d[campo[ev["tipo"]]] = d.get(campo[ev["tipo"]], 0) + 1
        estado = self._leer_estado()
        if M in estado:  # ya se habia sumado (no deberia pasar sin reiniciar): no se suma dos veces
            self._anotar("mongodb", "POST", "Ya estaba consolidado: no se vuelve a sumar.", via="lectura")
            return
        goleadores = sorted({ev["jugador"]["codigo"] for ev in g["eventos"] if ev["tipo"] == "Gol"})
        r = self._op("mongodb", "POST", f"POST /carga/jugadores/estadisticas   ({len(deltas)} jugadores)\n"
                                        "→ db.jugadores.bulkWrite([{updateOne: {filter: {_id}, update: {$inc: "
                                        "{'estadisticas.partidos_jugados': 1, 'estadisticas.goles': n, …}}}}, …])\n"
                                        f"goleadores: {', '.join(goleadores) or 'ninguno'}",
                     lambda: self._api("POST", "/carga/jugadores/estadisticas",
                                       {"incrementos": [{"jugador_id": c, **d} for c, d in deltas.items()]}, carga=True))
        if r is not None:
            estado[M] = deltas
            self._guardar_estado(estado)

    def _guardar_hinchas(self):
        estado = self._leer_estado()
        estado.setdefault("hinchas", {})[self.partido["codigo"]] = sorted(self.hinchas_usados)
        self._guardar_estado(estado)

    def _leer_estado(self) -> dict:
        try:
            return json.loads(ARCHIVO_ESTADO.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def _guardar_estado(self, estado: dict):
        ARCHIVO_ESTADO.write_text(json.dumps(estado, indent=1), encoding="utf-8")

    # --- Reiniciar: deja el partido como antes de sembrarlo ---

    def _reiniciar(self, p):
        self._preparar(p)
        self.fase = "reiniciando"
        self._anotar("sim", "reinicio", f"Reinicio de {p['codigo']}: se borra lo que escribió la simulación.")
        self._limpiar(p)
        self.fase = "libre"
        self._anotar("sim", "listo", f"{p['codigo']} quedó sin cargar.")

    def _limpiar(self, p):
        M = p["codigo"]
        ko = kickoff_utc(p)
        estado_previo = self._leer_estado()
        hinchas = sorted(set(estado_previo.get("hinchas", {}).get(M, [])) | self.hinchas_usados)
        self.corrida = uuid.uuid4().hex[:8]
        self._op("neo4j", "DELETE", f"DELETE /carga/partidos/{M}\n→ MATCH (ev:Evento)-[:OCURRE_EN]->(p:Partido {{codigo:'{M}'}}) "
                                    "DETACH DELETE ev, p",
                 lambda: self._api("DELETE", f"/carga/partidos/{M}", carga=True))
        self._op("iris", "DELETE", f"DELETE /carga/partidos/{M}/entidad-compleja\n→ Fixture.Partido.%DeleteId (borra tambien sus eventos, hijos)",
                 lambda: self._api("DELETE", f"/carga/partidos/{M}/entidad-compleja", carga=True))
        bloques = sorted({bloque(ko + timedelta(minutes=k)) for k in range(-60, 200, 5)})
        lotes = [hinchas[i:i + 20000] for i in range(0, len(hinchas), 20000)]
        self._op("cassandra", "DELETE", f"DELETE /carga/partidos/{M}/comentarios?bloque_horario=…   (×{len(bloques)} bloques de 5 min)\n"
                                        f"POST /carga/usuarios/comentarios/borrar   ({len(hinchas)} hinchas)\n"
                                        "→ DELETE por particion completa (en paralelo), nunca ALLOW FILTERING",
                 lambda: ([self._api("DELETE", f"/carga/partidos/{M}/comentarios", params={"bloque_horario": b}, carga=True) for b in bloques],
                          [self._api("POST", "/carga/usuarios/comentarios/borrar", {"usuarios": x}, carga=True) for x in lotes]),
                 filas=len(bloques) + len(hinchas))
        self._op("redis", "DELETE", f"DELETE /partidos/{M}/cache   POST /carga/sesiones/borrar ({len(hinchas)} hinchas)\n"
                                    f"→ DEL fixture2030:cache:partido:{M} y DEL de las sesiones, de a 500 claves",
                 lambda: (self._api("DELETE", f"/partidos/{M}/cache"),
                          [self._api("POST", "/carga/sesiones/borrar", {"usuarios": x}, carga=True) for x in lotes]),
                 filas=1 + len(hinchas))
        estado = self._leer_estado()
        if M in estado.get("hinchas", {}):
            del estado["hinchas"][M]
            self._guardar_estado(estado)
        self.hinchas_usados = set()
        if M in estado:
            deltas = estado[M]
            r = self._op("mongodb", "POST", f"POST /carga/jugadores/estadisticas   ({len(deltas)} jugadores, en negativo)\n"
                                            "→ bulkWrite con $inc negativo: se resta lo que sumó el partido",
                         lambda: self._api("POST", "/carga/jugadores/estadisticas",
                                           {"incrementos": [{"jugador_id": c, **{k: -v for k, v in d.items()}} for c, d in deltas.items()]},
                                           carga=True))
            if r is not None:
                del estado[M]
                self._guardar_estado(estado)
        self._anotar("influxdb", "sin borrar",
                     "InfluxDB no borra puntos sueltos. No hace falta: el guion es fijo, así que al volver a jugarlo se "
                     "escriben los mismos puntos (misma medición + tags + timestamp) y se pisan.", via="lectura")

    # --- Admin: la sesion vive en Redis, con el mismo modelo que las de los hinchas (por la API) ---

    def admin_entrar(self, usuario: str, clave: str) -> str | None:
        if not self.admin_clave:
            raise PermissionError("Falta DEMO_ADMIN_CLAVE en fixture2030-demo-en-vivo/.env (ver .env.example).")
        if not self.token_carga:
            raise PermissionError("Falta API_TOKEN_CARGA en el .env del Hito 10: la sesión de admin se guarda por la API.")
        if not (hmac.compare_digest(usuario.encode(), self.admin_usuario.encode())
                and hmac.compare_digest(clave.encode(), self.admin_clave.encode())):
            return None
        token = secrets.token_urlsafe(24)
        r = self._op("redis", "PUT (login)", f"PUT /carga/sesiones/{usuario}   {{rol: admin, ttl_s: 1800, token}}\n"
                                             f"→ HSET fixture2030:sesion:{usuario} rol admin … token <sha256>  +  EXPIRE 1800",
                     lambda: self._api("PUT", f"/carga/sesiones/{usuario}", {"rol": "admin", "ttl_s": 1800, "token": token}, carga=True))
        if r is None:
            raise ConnectionError("No se pudo guardar la sesión (Redis o la API no responden).")
        return f"{usuario}.{token}"

    def admin_validar(self, cookie: str | None, renovar: bool = False) -> dict | None:
        """Verifica el token contra el hash guardado en Redis (y renueva la sesion: vencimiento deslizante)."""
        if not cookie or "." not in cookie or not self.token_carga:
            return None
        usuario, token = cookie.split(".", 1)
        try:
            r = self._api("POST", f"/carga/sesiones/{usuario}/verificar", {"token": token}, carga=True)
        except ErrorApi:
            return None
        if not r.get("valida") or r.get("rol") != "admin":
            return None
        return {"usuario": usuario, "segundos_restantes": r.get("segundos_restantes")}

    def admin_salir(self, cookie: str | None):
        if cookie and "." in cookie:
            usuario = cookie.split(".", 1)[0]
            self._op("redis", "DELETE (logout)", f"DELETE /carga/sesiones/{usuario}\n→ DEL fixture2030:sesion:{usuario}",
                     lambda: self._api("DELETE", f"/carga/sesiones/{usuario}", carga=True))
