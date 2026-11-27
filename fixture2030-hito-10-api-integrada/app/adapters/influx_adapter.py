# -*- coding: utf-8 -*-
"""
Adaptador de InfluxDB 3 Core (RF7, 5.9). El producto habla HTTP + SQL, no un
cliente de los antiguos v1/v2: se usa `/api/v3/query_sql` directamente.

Respeta el modelo del Hito 8 (`docs/modelo_multidimensional.md`): la tabla
`estadisticas` tiene una muestra (`posesion_pct`, se agrega con AVG) y dos
contadores acumulados (`pases_completados`, `tiros`, se agregan con MAX,
nunca SUM). El adaptador no arma SQL libre: valida partido/equipo/ventana
antes de interpolar, porque esta API HTTP no admite bind parameters.
"""

import re
import threading

import httpx

from app.config import settings
from app.errors import DependenciaNoDisponible, ErrorDeValidacion, ErrorInterno, TiempoDeEsperaAgotado

_PATRON_ID = re.compile(r"^[A-Za-z0-9_-]{1,32}$")

# (campo, agregacion) permitidos -- coincide con la semantica documentada en el Hito 8.
AGREGACIONES_VALIDAS = {
    ("posesion_pct", "avg"),
    ("pases_completados", "max"),
    ("tiros", "max"),
}


def validar_identificador(valor: str, nombre: str) -> str:
    if not _PATRON_ID.match(valor):
        raise ErrorDeValidacion(f"{nombre} invalido: solo letras, numeros, '-' y '_' (recibido: {valor!r}).")
    return valor


def validar_agregacion(campo: str, funcion: str) -> tuple[str, str]:
    if (campo, funcion) not in AGREGACIONES_VALIDAS:
        permitidas = ", ".join(f"{c}:{f}" for c, f in sorted(AGREGACIONES_VALIDAS))
        raise ErrorDeValidacion(
            f"Combinacion campo/agregacion no soportada ({campo}:{funcion}). Permitidas: {permitidas}."
        )
    return campo, funcion


# Hito 12: httpx.post() crea un httpx.Client en cada llamada, y crear un
# cliente es caro: arma el contexto SSL aunque la URL sea http (en nuestra
# notebook, ~250 ms; ver docs/evidencia/prueba_hipotesis.txt del Hito 12).
# Con INFLUX_REUSAR_CLIENTE=1 se usa un unico cliente con pool de conexiones
# (httpx.Client se puede compartir entre threads). Con 0 queda como en el
# Hito 10: es la linea base de la prueba de carga.
_cliente = None
_cliente_lock = threading.Lock()
MAX_CONEXIONES = 20  # si hay mas consultas simultaneas, esperan una conexion libre (hasta el timeout -> 504)


def _cliente_compartido() -> httpx.Client:
    global _cliente
    with _cliente_lock:
        if _cliente is None:
            _cliente = httpx.Client(
                timeout=settings.influx.timeout_s,
                limits=httpx.Limits(max_connections=MAX_CONEXIONES, max_keepalive_connections=MAX_CONEXIONES),
            )
    return _cliente


def _consultar(sql: str) -> list[dict]:
    pedido = dict(
        headers={"Authorization": f"Bearer {settings.influx.token}"},
        json={"db": settings.influx.database, "q": sql, "format": "json"},
        timeout=settings.influx.timeout_s,
    )
    url = f"{settings.influx.url}/api/v3/query_sql"
    try:
        if settings.influx.reusar_cliente:
            respuesta = _cliente_compartido().post(url, **pedido)
        else:
            respuesta = httpx.post(url, **pedido)
    except httpx.TimeoutException as exc:
        raise TiempoDeEsperaAgotado("InfluxDB no respondio a tiempo.", detalle_interno=f"{sql}: {exc!r}") from exc
    except httpx.HTTPError as exc:
        raise DependenciaNoDisponible("InfluxDB no esta disponible.", detalle_interno=f"{sql}: {exc!r}") from exc
    if respuesta.status_code in (401, 403):
        raise DependenciaNoDisponible("InfluxDB rechazo el token de la API.",
                                      detalle_interno=f"{sql}: {respuesta.status_code} {respuesta.text}")
    if respuesta.status_code >= 500:
        raise DependenciaNoDisponible(
            "InfluxDB devolvio un error de servidor.", detalle_interno=f"{sql}: {respuesta.status_code} {respuesta.text}"
        )
    if respuesta.status_code >= 400:
        raise ErrorInterno(
            "InfluxDB rechazo la consulta generada por la API.",
            detalle_interno=f"{sql}: {respuesta.status_code} {respuesta.text}",
        )
    try:
        return respuesta.json()
    except ValueError as exc:
        raise ErrorInterno("Respuesta de InfluxDB no interpretable.", detalle_interno=str(exc)) from exc


def estadisticas_ventana(partido_id: str, equipo_id: str, desde_iso: str, hasta_iso: str, limite: int) -> list[dict]:
    """PA1 del Hito 8: ventana temporal de un equipo en un partido, sin agregar."""
    sql = (
        "SELECT time, equipo_id, posesion_pct, pases_completados, tiros "
        "FROM estadisticas "
        f"WHERE partido_id = '{partido_id}' AND equipo_id = '{equipo_id}' "
        f"AND time >= '{desde_iso}' AND time < '{hasta_iso}' "
        "ORDER BY time "
        f"LIMIT {limite}"
    )
    return _consultar(sql)


def estadisticas_agregadas(partido_id: str, equipo_id: str, desde_iso: str, hasta_iso: str, campo: str, funcion: str) -> list[dict]:
    """PA3 del Hito 8: agregacion por ventana, solo con la funcion correcta para el campo."""
    sql = (
        f"SELECT equipo_id, {funcion.upper()}({campo}) AS valor "
        "FROM estadisticas "
        f"WHERE partido_id = '{partido_id}' AND equipo_id = '{equipo_id}' "
        f"AND time >= '{desde_iso}' AND time < '{hasta_iso}' "
        "GROUP BY equipo_id"
    )
    return _consultar(sql)


def verificar_conectividad() -> bool:
    try:
        _consultar("SELECT 1 AS ok")
        return True
    except Exception:  # noqa: BLE001
        return False

# --- Carga (rutas /carga, solo admin) ----------------------------------------------

def escribir_puntos(lineas: list[str]) -> int:
    """Line protocol del modelo del Hito 8 (las lineas las arma el servicio, ya validadas).
    no_sync: InfluxDB confirma sin esperar a guardar el WAL en disco (~ms en vez de 200-900 ms); el
    punto se puede leer enseguida. Si InfluxDB se cayera en ese instante se perderia ese minuto: para
    estadisticas en vivo, que se reescriben cada minuto, es un precio aceptable."""
    url = f"{settings.influx.url}/api/v3/write_lp"
    pedido = dict(params={"db": settings.influx.database, "precision": "second", "no_sync": "true"},
                  headers={"Authorization": f"Bearer {settings.influx.token}"},
                  content="\n".join(lineas).encode("utf-8"), timeout=settings.influx.timeout_s)
    contexto = f"escribir_puntos({len(lineas)} lineas)"
    try:
        if settings.influx.reusar_cliente:
            respuesta = _cliente_compartido().post(url, **pedido)
        else:
            respuesta = httpx.post(url, **pedido)
    except httpx.TimeoutException as exc:
        raise TiempoDeEsperaAgotado("InfluxDB no respondio a tiempo.", detalle_interno=f"{contexto}: {exc!r}") from exc
    except httpx.HTTPError as exc:
        raise DependenciaNoDisponible("InfluxDB no esta disponible.", detalle_interno=f"{contexto}: {exc!r}") from exc
    if respuesta.status_code in (401, 403) or respuesta.status_code >= 500:
        raise DependenciaNoDisponible("InfluxDB rechazo la escritura.",
                                      detalle_interno=f"{contexto}: {respuesta.status_code} {respuesta.text}")
    if respuesta.status_code >= 400:
        raise ErrorInterno("InfluxDB rechazo las lineas generadas por la API.",
                           detalle_interno=f"{contexto}: {respuesta.status_code} {respuesta.text}")
    return len(lineas)

def estadisticas_por_minuto(partido_id: str, equipo_id: str, desde_iso: str, hasta_iso: str) -> list[dict]:
    """Las muestras son de a un segundo: para un partido entero se resumen por minuto con la regla
    del Hito 8 (AVG para la muestra, MAX para los contadores acumulados; nunca SUM)."""
    sql = (
        "SELECT date_bin(INTERVAL '1 minute', time) AS minuto, AVG(posesion_pct) AS posesion_pct, "
        "MAX(pases_completados) AS pases_completados, MAX(tiros) AS tiros, COUNT(*) AS muestras "
        "FROM estadisticas "
        f"WHERE partido_id = '{partido_id}' AND equipo_id = '{equipo_id}' "
        f"AND time >= '{desde_iso}' AND time < '{hasta_iso}' "
        "GROUP BY 1 ORDER BY 1"
    )
    return _consultar(sql)


def audiencia_por_region(partido_id: str, desde_iso: str, hasta_iso: str) -> list[dict]:
    """PA5 del Hito 8: pico (MAX) y carga sostenida (AVG) de usuarios conectados por region.
    Si todavia no se escribio ninguna audiencia, la tabla no existe: es una lista vacia, no un error."""
    sql = (
        "SELECT region, MAX(usuarios_conectados) AS pico, AVG(usuarios_conectados) AS promedio, COUNT(*) AS muestras "
        "FROM audiencia "
        f"WHERE partido_id = '{partido_id}' AND time >= '{desde_iso}' AND time < '{hasta_iso}' "
        "GROUP BY region ORDER BY pico DESC"
    )
    try:
        return _consultar(sql)
    except ErrorInterno as exc:
        if "audiencia" in str(exc.detalle_interno) and "not found" in str(exc.detalle_interno):
            return []
        raise
