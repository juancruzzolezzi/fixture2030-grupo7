# -*- coding: utf-8 -*-
"""Casos de uso de carga (rutas /carga, solo admin): dar de alta un partido y registrar su
desarrollo. Igual que las lecturas, cada operacion termina en UN solo adaptador: no hay una
"carga de partido" que escriba en dos bases a la vez. El que coordina (el sistema de carga o el
simulador de la demo) llama a una ruta por base, en el orden que necesite."""

import hmac
import re
from datetime import datetime, timezone

from app import metricas
from app.adapters import cassandra_adapter, influx_adapter, iris_adapter, mongo_adapter, neo4j_adapter, redis_adapter
from app.config import settings
from app.errors import CargaDeshabilitada, ConflictoDeNegocio, ErrorDeValidacion, NoAutorizado, RecursoNoEncontrado

_PATRON_PARTIDO = re.compile(r"^F2030-\d{3}$")
_PATRON_EVENTO = re.compile(r"^EVT-F2030-\d{3}-\d{2,3}$")
_PATRON_USUARIO = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
_PATRON_BLOQUE = re.compile(r"^\d{12}$")
SESION_TTL_S = 1800  # Hito 7: la sesion vence a los 30 minutos sin actividad


def verificar_token(token: str | None) -> None:
    if not settings.carga.token:
        raise CargaDeshabilitada("La carga de datos no esta habilitada en esta API (falta API_TOKEN_CARGA).")
    if not token or not hmac.compare_digest(token.encode(), settings.carga.token.encode()):
        raise NoAutorizado("Falta el token de carga o no es valido (header X-Token-Carga).")


def _partido(codigo: str) -> str:
    if not _PATRON_PARTIDO.match(codigo or ""):
        raise ErrorDeValidacion(f"codigo de partido invalido: {codigo!r}. Formato: F2030-NNN.")
    return codigo


def _usuario(usuario_id: str) -> str:
    if not _PATRON_USUARIO.match(usuario_id or ""):
        raise ErrorDeValidacion(f"usuario_id invalido: {usuario_id!r}.")
    return usuario_id


# --- Neo4j ---

def alta_partido_grafo(codigo: str, d) -> dict:
    _partido(codigo)
    if d.equipo_a.codigo == d.equipo_b.codigo:
        raise ErrorDeValidacion("Un partido necesita dos equipos distintos.")
    neo4j_adapter.alta_partido(codigo, {
        "a": d.equipo_a.codigo, "a_nombre": d.equipo_a.nombre, "a_conf": d.equipo_a.confederacion,
        "b": d.equipo_b.codigo, "b_nombre": d.equipo_b.nombre, "b_conf": d.equipo_b.confederacion,
        "sede": d.sede.codigo, "sede_nombre": d.sede.nombre, "sede_ciudad": d.sede.ciudad, "sede_pais": d.sede.pais,
        "fecha": d.fecha, "fase": d.fase, "grupo": d.grupo,
    })
    return {"codigo": codigo, "ok": True}


def cargar_convocados(codigo: str, d) -> dict:
    _partido(codigo)
    if not neo4j_adapter.existe_partido(codigo):
        raise RecursoNoEncontrado(f"No existe un partido con codigo {codigo!r} en Neo4j: darlo de alta primero.")
    n = neo4j_adapter.cargar_convocados(codigo, [j.model_dump() for j in d.jugadores])
    return {"codigo": codigo, "jugadores": n}


def registrar_evento_grafo(codigo: str, evento_codigo: str, d) -> dict:
    _partido(codigo)
    if not _PATRON_EVENTO.match(evento_codigo or "") or not evento_codigo.startswith(f"EVT-{codigo}-"):
        raise ErrorDeValidacion(f"codigo de evento invalido: {evento_codigo!r}. Formato: EVT-{codigo}-NN.")
    if d.tipo == "Sustitucion" and not d.sale_codigo:
        raise ErrorDeValidacion("Una Sustitucion necesita sale_codigo (el jugador que sale).")
    if not neo4j_adapter.registrar_evento(codigo, evento_codigo, d.tipo, d.minuto, d.jugador_codigo, d.sale_codigo):
        raise RecursoNoEncontrado(f"No existe el partido {codigo!r} o el jugador {d.jugador_codigo!r} en Neo4j.")
    return {"codigo": evento_codigo, "partido": codigo, "tipo": d.tipo, "minuto": d.minuto}


def borrar_partido_grafo(codigo: str) -> dict:
    _partido(codigo)
    return {"codigo": codigo, **neo4j_adapter.borrar_partido(codigo)}


# --- IRIS ---

def _resultado_iris(codigo: str, r: dict) -> dict:
    if r.get("ok"):
        return r
    motivo = r.get("motivo")
    if motivo == "no_existe":
        raise RecursoNoEncontrado(f"IRIS no tiene registrado un partido con codigo {codigo!r}.")
    if motivo == "ya_existe":
        raise ConflictoDeNegocio(f"IRIS ya tiene el partido {codigo!r}: borrarlo antes de volver a crearlo.")
    if motivo == "finalizado":
        raise ConflictoDeNegocio(f"El partido {codigo!r} esta Finalizado: no admite eventos nuevos.")
    raise ErrorDeValidacion("IRIS rechazo el objeto (regla del modelo).", detalle_interno=r.get("detalle"))


def alta_partido_entidad(codigo: str, d) -> dict:
    _partido(codigo)
    if d.local == d.visitante:
        raise ErrorDeValidacion("Local y visitante tienen que ser distintos.")
    r = iris_adapter.crear_partido(codigo, d.sede, d.local, d.visitante, d.fecha or "", d.arbitro.nombre, d.arbitro.nacionalidad)
    _resultado_iris(codigo, r)
    return {"codigo": codigo, "estado": r.get("estado", "Pendiente")}


def registrar_evento_entidad(codigo: str, d) -> dict:
    _partido(codigo)
    r = iris_adapter.registrar_evento(codigo, d.tipo, d.minuto, d.jugador.nombre, d.jugador.nacionalidad, d.jugador.numero, d.jugador.posicion)
    _resultado_iris(codigo, r)
    return {"codigo": codigo, "eventos": r.get("eventos")}


def borrar_partido_entidad(codigo: str) -> dict:
    _partido(codigo)
    r = _resultado_iris(codigo, iris_adapter.borrar_partido(codigo))
    return {"codigo": codigo, "borrado": bool(r.get("borrado"))}


# --- InfluxDB ---

def _epoch(iso: str) -> int:
    try:
        t = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ErrorDeValidacion(f"time invalido: {iso!r}. Formato ISO 8601, p.ej. 2030-06-14T23:01:00Z.") from exc
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return int(t.timestamp())


def escribir_estadisticas(codigo: str, d) -> dict:
    """Modelo del Hito 8: tags partido_id/equipo_id/sede; posesion_pct float, pases y tiros enteros.
    Mismo punto (medicion + tags + timestamp) = se pisa: reescribir un minuto no lo duplica."""
    _partido(codigo)
    lineas = [f"estadisticas,partido_id={codigo},equipo_id={p.equipo_id},sede={p.sede} "
              f"posesion_pct={float(p.posesion_pct)},pases_completados={p.pases_completados}i,tiros={p.tiros}i {_epoch(p.time)}"
              for p in d.puntos]
    return {"codigo": codigo, "escritos": influx_adapter.escribir_puntos(lineas)}


# --- MongoDB ---

def incrementar_estadisticas(d) -> dict:
    """$inc en las estadisticas de cada jugador (acepta negativos: es como se deshace una carga)."""
    incrementos = {}
    for i in d.incrementos:
        campos = {k: v for k, v in i.model_dump(exclude={"jugador_id"}).items() if v}
        acumulado = incrementos.setdefault(i.jugador_id, {})
        for k, v in campos.items():
            acumulado[k] = acumulado.get(k, 0) + v
    return mongo_adapter.incrementar_estadisticas(incrementos)


# --- Redis ---

def guardar_cache(codigo: str, d) -> dict:
    _partido(codigo)
    redis_adapter.guardar_cache_partido(codigo, d.contenido, d.ttl_s)
    return {"partido_id": codigo, "ttl_s": d.ttl_s}


def guardar_sesion(usuario_id: str, d) -> dict:
    _usuario(usuario_id)
    return {"usuario_id": usuario_id, "rol": d.rol, "segundos_restantes": redis_adapter.guardar_sesion(usuario_id, d.rol, d.ttl_s, d.token)}


def registrar_actividad(usuario_id: str) -> dict:
    _usuario(usuario_id)
    r = redis_adapter.registrar_actividad(usuario_id, SESION_TTL_S)
    if r is None:
        raise RecursoNoEncontrado(f"No hay sesion para {usuario_id!r} (no existe o ya vencio).")
    return {"usuario_id": usuario_id, **r}


def verificar_sesion(usuario_id: str, d) -> dict:
    _usuario(usuario_id)
    r = redis_adapter.verificar_sesion(usuario_id, d.token, SESION_TTL_S)
    if r is None:
        raise RecursoNoEncontrado(f"No hay sesion para {usuario_id!r} (no existe o ya vencio).")
    return {"usuario_id": usuario_id, **r}


def borrar_sesion(usuario_id: str) -> dict:
    _usuario(usuario_id)
    return {"usuario_id": usuario_id, "habia_valor": redis_adapter.borrar_sesion(usuario_id)}


# --- Cassandra ---

def borrar_comentarios_bloque(codigo: str, bloque_horario: str) -> dict:
    _partido(codigo)
    if not _PATRON_BLOQUE.match(bloque_horario or ""):
        raise ErrorDeValidacion(f"bloque_horario invalido: {bloque_horario!r}. Formato esperado AAAAMMDDHHmm.")
    cassandra_adapter.borrar_comentarios_bloque(codigo, bloque_horario)
    return {"partido_id": codigo, "bloque_horario": bloque_horario, "borrado": True}


def borrar_comentarios_de_usuario(usuario_id: str) -> dict:
    _usuario(usuario_id)
    cassandra_adapter.borrar_comentarios_de_usuario(usuario_id)
    return {"usuario_id": usuario_id, "borrado": True}

# --- Carga masiva (picos de un partido) ---

def _usuarios(ids: list[str]) -> list[str]:
    for u in ids:
        _usuario(u)
    return list(dict.fromkeys(ids))  # sin repetidos, en el mismo orden


def comentarios_lote(codigo: str, bloque_horario: str, d) -> dict:
    """Muchos comentarios en UNA particion (partido, bloque): la forma en que llega un pico de gol."""
    _partido(codigo)
    if not _PATRON_BLOQUE.match(bloque_horario or ""):
        raise ErrorDeValidacion(f"bloque_horario invalido: {bloque_horario!r}. Formato esperado AAAAMMDDHHmm.")
    _usuarios([c.usuario_id for c in d.comentarios])
    r = cassandra_adapter.crear_comentarios_lote(codigo, bloque_horario, [c.model_dump() for c in d.comentarios])
    metricas.contar_comentario(codigo, r["en_comentarios_por_bloque"])
    return {"partido_id": codigo, "bloque_horario": bloque_horario, **r}


def actividad_lote(d) -> dict:
    usuarios = _usuarios(d.usuarios)
    return {"sesiones": redis_adapter.actividad_lote(usuarios, d.rol, SESION_TTL_S), "ttl_s": SESION_TTL_S}


def borrar_sesiones_lote(d) -> dict:
    return {"borradas": redis_adapter.borrar_sesiones_lote(_usuarios(d.usuarios))}


def borrar_comentarios_de_usuarios(d) -> dict:
    return {"particiones_borradas": cassandra_adapter.borrar_comentarios_de_usuarios(_usuarios(d.usuarios))}


def escribir_audiencia(codigo: str, d) -> dict:
    """Tabla `audiencia` del Hito 8: tags partido_id y region (12 valores), field usuarios_conectados."""
    _partido(codigo)
    lineas = [f"audiencia,partido_id={codigo},region={p.region} usuarios_conectados={p.usuarios_conectados}i {_epoch(p.time)}"
              for p in d.puntos]
    return {"codigo": codigo, "escritos": influx_adapter.escribir_puntos(lineas)}
