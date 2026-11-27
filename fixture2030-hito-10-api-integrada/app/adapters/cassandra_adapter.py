# -*- coding: utf-8 -*-
"""
Adaptador de Cassandra (RF5, 5.7). Respeta la tabla y la clave de particion
del Hito 6: `comentarios_por_bloque`, particionada por (partido_id,
bloque_horario). Nunca se consulta sin ambos componentes de la particion
(evitar ALLOW FILTERING es una restriccion explicita de la consigna).
"""

import uuid
from datetime import datetime, timezone

from cassandra import OperationTimedOut, ReadTimeout, WriteTimeout
from cassandra.cluster import Cluster, NoHostAvailable
from cassandra.concurrent import execute_concurrent_with_args
from cassandra.query import SimpleStatement

from app.config import settings
from app.errors import DependenciaNoDisponible, ErrorInterno, TiempoDeEsperaAgotado

_session = None

NAMESPACE_API = uuid.UUID("6ea1f0c0-0000-4000-8000-000000000010")  # fijo: ids deterministicos para reintentos (RF19)


def _sesion_activa():
    global _session
    if _session is None:
        cluster = Cluster(list(settings.cassandra.hosts), port=settings.cassandra.puerto,
                          connect_timeout=settings.cassandra.timeout_s)
        _session = cluster.connect(settings.cassandra.keyspace)
        _session.default_timeout = settings.cassandra.timeout_s
    return _session


def _traducir(exc: Exception, contexto: str):
    if isinstance(exc, (OperationTimedOut, ReadTimeout, WriteTimeout)):
        raise TiempoDeEsperaAgotado("Cassandra no respondio a tiempo.", detalle_interno=f"{contexto}: {exc!r}") from exc
    if isinstance(exc, NoHostAvailable):
        raise DependenciaNoDisponible(
            "Cassandra no esta disponible.",
            detalle_interno=f"{contexto}: {exc!r}",
        ) from exc
    raise ErrorInterno("Fallo inesperado consultando Cassandra.", detalle_interno=f"{contexto}: {exc!r}") from exc


def listar_comentarios(partido_id: str, bloque_horario: str, limite: int) -> list[dict]:
    """Lectura paginada por particion completa (RF5, RNF12/RNF13): nunca una
    particion sin su bloque. Ya viene ordenado por la CLUSTERING ORDER de la tabla."""
    consulta = SimpleStatement(
        "SELECT creado_en, comentario_id, usuario_id, usuario_nombre, contenido, estado, likes "
        "FROM comentarios_por_bloque WHERE partido_id = %s AND bloque_horario = %s LIMIT %s",
        fetch_size=limite,
    )
    try:
        filas = _sesion_activa().execute(consulta, (partido_id, bloque_horario, limite))
        resultado = []
        for f in filas:
            fila = dict(f._asdict())
            fila["comentario_id"] = str(fila["comentario_id"])  # uuid.UUID -> str para el schema de salida
            resultado.append(fila)
        return resultado
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"listar_comentarios({partido_id},{bloque_horario})")


def crear_comentario(partido_id: str, bloque_horario: str, usuario_id: str, usuario_nombre: str, contenido: str, clave_idempotencia: str) -> dict:
    """Creacion respetando la particion de diseño (RF5). El id del comentario se
    deriva de una clave de idempotencia que aporta el consumidor: reintentar
    la misma request escribe la misma fila, no duplica (RF19)."""
    comentario_id = uuid.uuid5(NAMESPACE_API, f"{partido_id}|{bloque_horario}|{clave_idempotencia}")
    creado_en = datetime.now(timezone.utc)
    try:
        _sesion_activa().execute(
            "INSERT INTO comentarios_por_bloque "
            "(partido_id, bloque_horario, creado_en, comentario_id, usuario_id, usuario_nombre, contenido, estado, likes, reportes) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (partido_id, bloque_horario, creado_en, comentario_id, usuario_id, usuario_nombre, contenido, "visible", 0, 0),
        )
        _sesion_activa().execute(
            "INSERT INTO comentarios_por_usuario (usuario_id, creado_en, comentario_id, partido_id, contenido) "
            "VALUES (%s, %s, %s, %s, %s)",
            (usuario_id, creado_en, comentario_id, partido_id, contenido),
        )
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"crear_comentario({partido_id},{bloque_horario})")
    return {
        "comentario_id": str(comentario_id),
        "partido_id": partido_id,
        "bloque_horario": bloque_horario,
        "creado_en": creado_en,
        "usuario_id": usuario_id,
        "usuario_nombre": usuario_nombre,
        "contenido": contenido,
        "estado": "visible",
        "likes": 0,
    }


def verificar_conectividad() -> bool:
    try:
        _sesion_activa().execute("SELECT release_version FROM system.local")
        return True
    except Exception:  # noqa: BLE001
        return False

# --- Carga (rutas /carga, solo admin) ----------------------------------------------
# Siempre por clave de particion completa: se borra una particion entera, nunca con ALLOW FILTERING.

def borrar_comentarios_bloque(partido_id: str, bloque_horario: str) -> None:
    try:
        _sesion_activa().execute("DELETE FROM comentarios_por_bloque WHERE partido_id = %s AND bloque_horario = %s",
                                 (partido_id, bloque_horario))
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"borrar_comentarios_bloque({partido_id},{bloque_horario})")


def borrar_comentarios_de_usuario(usuario_id: str) -> None:
    """Vista por usuario (comentarios_por_usuario): una particion por usuario."""
    try:
        _sesion_activa().execute("DELETE FROM comentarios_por_usuario WHERE usuario_id = %s", (usuario_id,))
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"borrar_comentarios_de_usuario({usuario_id})")

# --- Carga masiva (picos de un gol) ---
# Un pico son cientos de comentarios por segundo en la MISMA particion (partido, bloque). No se usa
# BATCH: Cassandra avisa a los 5 KB y rechaza a los 50 KB, y un batch no es mas rapido que escribir
# en paralelo. Se usan sentencias preparadas y execute_concurrent (hasta 64 en vuelo): es la forma
# recomendada de cargar mucho. Las dos tablas, igual que en crear_comentario.
_CONCURRENCIA = 64
_preparadas = {}


def _preparada(cql: str):
    if cql not in _preparadas:
        _preparadas[cql] = _sesion_activa().prepare(cql)
    return _preparadas[cql]


def _resultado_concurrente(resultados, contexto: str) -> int:
    ok, primer_error = 0, None
    for exito, valor in resultados:
        if exito:
            ok += 1
        elif primer_error is None:
            primer_error = valor
    if ok == 0 and primer_error is not None:
        _traducir(primer_error, contexto)
    return ok


def crear_comentarios_lote(partido_id: str, bloque_horario: str, comentarios: list[dict]) -> dict:
    """Mismo id determinista que crear_comentario (uuid5 de partido|bloque|clave): reintentar un lote no
    duplica la fila del bloque. Devuelve cuantos entraron en cada tabla."""
    ahora = datetime.now(timezone.utc)
    filas = [(c, uuid.uuid5(NAMESPACE_API, f"{partido_id}|{bloque_horario}|{c['clave_idempotencia']}")) for c in comentarios]
    contexto = f"crear_comentarios_lote({partido_id},{bloque_horario},{len(comentarios)})"
    try:
        por_bloque = _preparada(
            "INSERT INTO comentarios_por_bloque "
            "(partido_id, bloque_horario, creado_en, comentario_id, usuario_id, usuario_nombre, contenido, estado, likes, reportes) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 'visible', 0, 0)")
        por_usuario = _preparada(
            "INSERT INTO comentarios_por_usuario (usuario_id, creado_en, comentario_id, partido_id, contenido) VALUES (?, ?, ?, ?, ?)")
        en_bloque = _resultado_concurrente(execute_concurrent_with_args(
            _sesion_activa(), por_bloque,
            [(partido_id, bloque_horario, ahora, cid, c["usuario_id"], c["usuario_nombre"], c["contenido"]) for c, cid in filas],
            concurrency=_CONCURRENCIA, raise_on_first_error=False), contexto)
        en_usuario = _resultado_concurrente(execute_concurrent_with_args(
            _sesion_activa(), por_usuario,
            [(c["usuario_id"], ahora, cid, partido_id, c["contenido"]) for c, cid in filas],
            concurrency=_CONCURRENCIA, raise_on_first_error=False), contexto)
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, contexto)
    return {"recibidos": len(comentarios), "en_comentarios_por_bloque": en_bloque, "en_comentarios_por_usuario": en_usuario}


def borrar_comentarios_de_usuarios(usuarios: list[str]) -> int:
    contexto = f"borrar_comentarios_de_usuarios({len(usuarios)})"
    try:
        sentencia = _preparada("DELETE FROM comentarios_por_usuario WHERE usuario_id = ?")
        return _resultado_concurrente(execute_concurrent_with_args(
            _sesion_activa(), sentencia, [(u,) for u in usuarios], concurrency=_CONCURRENCIA, raise_on_first_error=False), contexto)
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, contexto)
