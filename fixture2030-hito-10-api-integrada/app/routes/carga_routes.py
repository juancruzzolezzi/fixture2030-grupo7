# -*- coding: utf-8 -*-
"""Rutas /carga: alta y desarrollo de un partido, solo para el admin (header X-Token-Carga).

Hasta el Hito 13 la API era de lectura (salvo comentarios y cambio de estado). Estas rutas
completan el ciclo de un partido sin saltear la API: cada una escribe en UNA base, por su
adaptador, y queda medida en Prometheus igual que las lecturas. Sin API_TOKEN_CARGA en el
.env responden 503 y la API sigue siendo de solo lectura."""

from fastapi import APIRouter, Depends, Header, Query, status

from app.schemas.carga import (
    AltaEntidadRequest,
    AudienciaCargaRequest,
    ComentariosLoteRequest,
    UsuariosLoteRequest,
    AltaPartidoRequest,
    CacheCargaRequest,
    ConvocadosRequest,
    EstadisticasCargaRequest,
    EventoEntidadRequest,
    EventoGrafoRequest,
    IncrementosRequest,
    SesionCargaRequest,
    VerificarSesionRequest,
)
from app.schemas.common import RespuestaError
from app.services import carga_service


def token_de_carga(x_token_carga: str | None = Header(None, description="Token de carga (API_TOKEN_CARGA del .env)")):
    carga_service.verificar_token(x_token_carga)


ERRORES = {400: {"model": RespuestaError}, 401: {"model": RespuestaError}, 503: {"model": RespuestaError}}
router = APIRouter(prefix="/carga", dependencies=[Depends(token_de_carga)], responses=ERRORES)
NEO4J, IRIS, INFLUX = ["Carga (admin): Neo4j"], ["Carga (admin): IRIS"], ["Carga (admin): InfluxDB"]
MONGO, REDIS, CASSANDRA = ["Carga (admin): MongoDB"], ["Carga (admin): Redis"], ["Carga (admin): Cassandra"]
NO_EXISTE = {404: {"model": RespuestaError}}
CONFLICTO = {404: {"model": RespuestaError}, 409: {"model": RespuestaError}}


# --- Neo4j ---

@router.put("/partidos/{codigo}", tags=NEO4J, summary="Alta del partido en el grafo: equipos, sede y relaciones (MERGE)")
def alta_partido_grafo(codigo: str, cuerpo: AltaPartidoRequest):
    return carga_service.alta_partido_grafo(codigo, cuerpo)


@router.put("/partidos/{codigo}/convocados", tags=NEO4J, responses=NO_EXISTE,
            summary="Convocados del partido: (:Jugador)-[:PERTENECE_A]->(:Equipo), con el _id de MongoDB")
def cargar_convocados(codigo: str, cuerpo: ConvocadosRequest):
    return carga_service.cargar_convocados(codigo, cuerpo)


@router.put("/partidos/{codigo}/eventos/{evento_codigo}", tags=NEO4J, responses=NO_EXISTE,
            summary="Registrar un evento: (:Jugador)-[:PROTAGONIZA]->(:Evento)-[:OCURRE_EN]->(:Partido) (idempotente)")
def registrar_evento_grafo(codigo: str, evento_codigo: str, cuerpo: EventoGrafoRequest):
    return carga_service.registrar_evento_grafo(codigo, evento_codigo, cuerpo)


@router.delete("/partidos/{codigo}", tags=NEO4J, summary="Borrar el partido y sus eventos del grafo")
def borrar_partido_grafo(codigo: str):
    return carga_service.borrar_partido_grafo(codigo)


# --- IRIS ---

@router.put("/partidos/{codigo}/entidad-compleja", tags=IRIS, status_code=status.HTTP_201_CREATED, responses=CONFLICTO,
            summary="Alta del objeto Partido en IRIS: nace Pendiente, con su arbitro principal")
def alta_partido_entidad(codigo: str, cuerpo: AltaEntidadRequest):
    return carga_service.alta_partido_entidad(codigo, cuerpo)


@router.post("/partidos/{codigo}/entidad-compleja/eventos", tags=IRIS, status_code=status.HTTP_201_CREATED, responses=CONFLICTO,
             summary="Agregar un evento como hijo del objeto Partido (409 si esta Finalizado)")
def registrar_evento_entidad(codigo: str, cuerpo: EventoEntidadRequest):
    return carga_service.registrar_evento_entidad(codigo, cuerpo)


@router.delete("/partidos/{codigo}/entidad-compleja", tags=IRIS, summary="Borrar el objeto Partido (borra tambien sus eventos)")
def borrar_partido_entidad(codigo: str):
    return carga_service.borrar_partido_entidad(codigo)


# --- InfluxDB ---

@router.post("/partidos/{codigo}/estadisticas", tags=INFLUX,
             summary="Escribir puntos de estadisticas (line protocol; el mismo punto se pisa, no se duplica)")
def escribir_estadisticas(codigo: str, cuerpo: EstadisticasCargaRequest):
    return carga_service.escribir_estadisticas(codigo, cuerpo)


# --- MongoDB ---

@router.post("/jugadores/estadisticas", tags=MONGO,
             summary="Sumar a las estadisticas de los jugadores ($inc en un bulkWrite; negativos para deshacer)")
def incrementar_estadisticas(cuerpo: IncrementosRequest):
    return carga_service.incrementar_estadisticas(cuerpo)


# --- Redis ---

@router.put("/partidos/{codigo}/cache", tags=REDIS, summary="Guardar la cache del partido (SET ... EX ttl_s)")
def guardar_cache(codigo: str, cuerpo: CacheCargaRequest):
    return carga_service.guardar_cache(codigo, cuerpo)


@router.put("/sesiones/{usuario_id}", tags=REDIS, summary="Crear una sesion (Hash + EXPIRE; el token se guarda hasheado)")
def guardar_sesion(usuario_id: str, cuerpo: SesionCargaRequest):
    return carga_service.guardar_sesion(usuario_id, cuerpo)


@router.post("/sesiones/{usuario_id}/actividad", tags=REDIS, responses=NO_EXISTE,
             summary="Registrar actividad: suma una pagina y renueva los 30 min (vencimiento deslizante)")
def registrar_actividad(usuario_id: str):
    return carga_service.registrar_actividad(usuario_id)


@router.post("/sesiones/{usuario_id}/verificar", tags=REDIS, responses=NO_EXISTE,
             summary="Verificar el token de una sesion; si es valido, la renueva")
def verificar_sesion(usuario_id: str, cuerpo: VerificarSesionRequest):
    return carga_service.verificar_sesion(usuario_id, cuerpo)


@router.delete("/sesiones/{usuario_id}", tags=REDIS, summary="Cerrar una sesion (DEL)")
def borrar_sesion(usuario_id: str):
    return carga_service.borrar_sesion(usuario_id)


# --- Cassandra ---

@router.delete("/partidos/{codigo}/comentarios", tags=CASSANDRA,
               summary="Borrar una particion de comentarios: (partido_id, bloque_horario) completa")
def borrar_comentarios_bloque(codigo: str, bloque_horario: str = Query(..., description="AAAAMMDDHHmm")):
    return carga_service.borrar_comentarios_bloque(codigo, bloque_horario)


@router.delete("/usuarios/{usuario_id}/comentarios", tags=CASSANDRA,
               summary="Borrar la vista por usuario de sus comentarios (particion de comentarios_por_usuario)")
def borrar_comentarios_de_usuario(usuario_id: str):
    return carga_service.borrar_comentarios_de_usuario(usuario_id)

# --- Carga masiva (picos de un partido) ---

@router.post("/partidos/{codigo}/comentarios/lote", tags=CASSANDRA,
             summary="Muchos comentarios en una particion (partido, bloque): sentencias preparadas en paralelo, en las dos tablas")
def comentarios_lote(codigo: str, cuerpo: ComentariosLoteRequest, bloque_horario: str = Query(..., description="AAAAMMDDHHmm")):
    return carga_service.comentarios_lote(codigo, bloque_horario, cuerpo)


@router.post("/usuarios/comentarios/borrar", tags=CASSANDRA,
             summary="Borrar la vista por usuario de muchos usuarios (una particion por usuario, en paralelo)")
def borrar_comentarios_de_usuarios(cuerpo: UsuariosLoteRequest):
    return carga_service.borrar_comentarios_de_usuarios(cuerpo)


@router.post("/sesiones/actividad", tags=REDIS,
             summary="Actividad de muchos usuarios en un pipeline: crea la sesion si no existe, suma una pagina y renueva el TTL")
def actividad_lote(cuerpo: UsuariosLoteRequest):
    return carga_service.actividad_lote(cuerpo)


@router.post("/sesiones/borrar", tags=REDIS, summary="Cerrar muchas sesiones (DEL de a 500 claves)")
def borrar_sesiones_lote(cuerpo: UsuariosLoteRequest):
    return carga_service.borrar_sesiones_lote(cuerpo)


@router.post("/partidos/{codigo}/audiencia", tags=INFLUX,
             summary="Escribir usuarios conectados por region (tabla audiencia del Hito 8)")
def escribir_audiencia(codigo: str, cuerpo: AudienciaCargaRequest):
    return carga_service.escribir_audiencia(codigo, cuerpo)
