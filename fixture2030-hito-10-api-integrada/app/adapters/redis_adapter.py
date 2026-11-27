# -*- coding: utf-8 -*-
"""
Adaptador de Redis (RF6, 5.8). Respeta la convencion de claves del Hito 7:
`fixture2030:<dominio>:<id>`. El token de sesion nunca se expone (vive en el
Hash pero no se devuelve en la respuesta, tal como documenta el Hito 7).
"""

import hashlib
import hmac
from datetime import datetime, timezone

import redis
from redis.backoff import ConstantBackoff
from redis.exceptions import RedisError, TimeoutError as RedisTimeoutError
from redis.retry import Retry

from app.config import settings
from app.errors import DependenciaNoDisponible, ErrorInterno, TiempoDeEsperaAgotado

_cliente: redis.Redis | None = None


def _activo() -> redis.Redis:
    global _cliente
    if _cliente is None:
        _cliente = redis.Redis(
            host=settings.redis.host,
            port=settings.redis.puerto,
            db=settings.redis.db,
            socket_connect_timeout=settings.redis.timeout_s,
            socket_timeout=settings.redis.timeout_s,
            # redis-py reintenta 3 veces por defecto: con Redis caido el 503 tardaba
            # ~4,8 s con un timeout de 2 s (Hito 11). Se deja 1 reintento.
            retry=Retry(ConstantBackoff(0.1), 1),
            decode_responses=True,
        )
    return _cliente


def _traducir(exc: Exception, contexto: str):
    if isinstance(exc, RedisTimeoutError):
        raise TiempoDeEsperaAgotado("Redis no respondio a tiempo.", detalle_interno=f"{contexto}: {exc!r}") from exc
    if isinstance(exc, RedisError):
        raise DependenciaNoDisponible(
            "Redis no esta disponible.",
            detalle_interno=f"{contexto}: {exc!r}",
        ) from exc
    raise ErrorInterno("Fallo inesperado consultando Redis.", detalle_interno=f"{contexto}: {exc!r}") from exc


def obtener_sesion(usuario_id: str) -> dict | None:
    """Ausente o expirada se ven igual desde Redis (la clave ya no esta): se
    devuelve None en los dos casos, tal como advierte RF6."""
    clave = f"fixture2030:sesion:{usuario_id}"
    try:
        datos = _activo().hgetall(clave)
        if not datos:
            return None
        ttl = _activo().ttl(clave)
        datos.pop("token", None)  # nunca se expone, aunque existiera (Hito 7, seguridad local)
        datos["segundos_restantes"] = ttl if ttl and ttl > 0 else None
        return datos
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"obtener_sesion({usuario_id})")


def obtener_cache_partido(partido_id: str) -> str | None:
    clave = f"fixture2030:cache:partido:{partido_id}"
    try:
        return _activo().get(clave)
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"obtener_cache_partido({partido_id})")


def invalidar_cache_partido(partido_id: str) -> bool:
    """True si habia algo para borrar, False si ya estaba vacio (idempotente, RF19)."""
    clave = f"fixture2030:cache:partido:{partido_id}"
    try:
        return _activo().delete(clave) > 0
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"invalidar_cache_partido({partido_id})")


def verificar_conectividad() -> bool:
    try:
        return bool(_activo().ping())
    except Exception:  # noqa: BLE001
        return False

# --- Carga (rutas /carga, solo admin) ----------------------------------------------
# Misma convencion de claves del Hito 7. El token de sesion se guarda hasheado (sha256) y nunca se devuelve.

def _ahora() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def guardar_cache_partido(partido_id: str, contenido: str, ttl_s: int) -> None:
    try:
        _activo().set(f"fixture2030:cache:partido:{partido_id}", contenido, ex=ttl_s)
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"guardar_cache_partido({partido_id})")


def guardar_sesion(usuario_id: str, rol: str, ttl_s: int, token: str | None) -> int:
    clave = f"fixture2030:sesion:{usuario_id}"
    campos = {"rol": rol, "estado": "activa", "ultimo_acceso": _ahora(), "paginas_vistas": 1}
    if token:
        campos["token"] = hashlib.sha256(token.encode()).hexdigest()
    try:
        _activo().pipeline().delete(clave).hset(clave, mapping=campos).expire(clave, ttl_s).execute()
        return ttl_s
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"guardar_sesion({usuario_id})")


def registrar_actividad(usuario_id: str, ttl_s: int) -> dict | None:
    """Vencimiento deslizante (Hito 7): cada accion suma una pagina y renueva el TTL. None si no hay sesion."""
    clave = f"fixture2030:sesion:{usuario_id}"
    try:
        if not _activo().exists(clave):
            return None
        paginas, _, _ = (_activo().pipeline().hincrby(clave, "paginas_vistas", 1)
                         .hset(clave, "ultimo_acceso", _ahora()).expire(clave, ttl_s).execute())
        return {"paginas_vistas": paginas, "segundos_restantes": ttl_s}
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"registrar_actividad({usuario_id})")


def verificar_sesion(usuario_id: str, token: str, ttl_s: int) -> dict | None:
    """Compara el token contra el hash guardado; si coincide, renueva la sesion. None si no hay sesion."""
    clave = f"fixture2030:sesion:{usuario_id}"
    try:
        datos = _activo().hgetall(clave)
        if not datos:
            return None
        valida = hmac.compare_digest(datos.get("token", ""), hashlib.sha256(token.encode()).hexdigest())
        if valida:
            _activo().pipeline().hincrby(clave, "paginas_vistas", 1).hset(clave, "ultimo_acceso", _ahora()).expire(clave, ttl_s).execute()
        ttl = _activo().ttl(clave)
        return {"valida": valida, "rol": datos.get("rol"), "segundos_restantes": ttl if ttl and ttl > 0 else None}
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"verificar_sesion({usuario_id})")


def borrar_sesion(usuario_id: str) -> bool:
    try:
        return _activo().delete(f"fixture2030:sesion:{usuario_id}") > 0
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"borrar_sesion({usuario_id})")

def actividad_lote(usuarios: list[str], rol: str, ttl_s: int) -> int:
    """Un pipeline para miles de hinchas: si la sesion no existe la crea (HSETNX), suma una pagina,
    actualiza el ultimo acceso y renueva el TTL. Un viaje de red por lote, no uno por usuario."""
    ahora = _ahora()
    try:
        pipe = _activo().pipeline(transaction=False)
        for u in usuarios:
            clave = f"fixture2030:sesion:{u}"
            pipe.hsetnx(clave, "rol", rol).hsetnx(clave, "estado", "activa")
            pipe.hincrby(clave, "paginas_vistas", 1).hset(clave, "ultimo_acceso", ahora).expire(clave, ttl_s)
        pipe.execute()
        return len(usuarios)
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"actividad_lote({len(usuarios)})")


def borrar_sesiones_lote(usuarios: list[str]) -> int:
    try:
        borradas = 0
        for i in range(0, len(usuarios), 500):
            borradas += _activo().delete(*[f"fixture2030:sesion:{u}" for u in usuarios[i:i + 500]])
        return borradas
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"borrar_sesiones_lote({len(usuarios)})")
