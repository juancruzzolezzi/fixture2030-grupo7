# -*- coding: utf-8 -*-
"""Schemas de las rutas /carga (solo admin): el alta y el desarrollo de un partido,
cada uno escrito en la base que el proyecto eligio para ese dato."""

from typing import Literal

from pydantic import BaseModel, Field

CodigoEquipo = Field(..., pattern=r"^[A-Z]{3}$")
TIPOS_EVENTO = Literal["Gol", "Amarilla", "Roja", "Sustitucion"]
POSICIONES = Literal["Arquero", "Defensor", "Mediocampista", "Delantero"]


# --- Neo4j ---

class EquipoCarga(BaseModel):
    codigo: str = CodigoEquipo
    nombre: str = Field(..., min_length=1, max_length=60)
    confederacion: str | None = Field(None, max_length=20)


class SedeCarga(BaseModel):
    codigo: str = CodigoEquipo
    nombre: str = Field(..., min_length=1, max_length=80)
    ciudad: str = Field(..., min_length=1, max_length=60)
    pais: str = Field(..., min_length=1, max_length=60)


class AltaPartidoRequest(BaseModel):
    fecha: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$", description="AAAA-MM-DD")
    fase: str = Field("Fase de grupos", max_length=40)
    grupo: str | None = Field(None, max_length=4)
    sede: SedeCarga
    equipo_a: EquipoCarga
    equipo_b: EquipoCarga


class JugadorConvocado(BaseModel):
    codigo: str = Field(..., pattern=r"^[A-Z]{3}-\d{2}$", description="El mismo _id de MongoDB, p.ej. URU-09")
    nombre: str = Field(..., min_length=1, max_length=60)
    apellido: str = Field(..., min_length=1, max_length=60)
    dorsal: int = Field(..., ge=1, le=99)
    posicion: POSICIONES
    equipo: str = CodigoEquipo


class ConvocadosRequest(BaseModel):
    jugadores: list[JugadorConvocado] = Field(..., min_length=1, max_length=120)


class EventoGrafoRequest(BaseModel):
    tipo: TIPOS_EVENTO
    minuto: int = Field(..., ge=1, le=130)
    jugador_codigo: str = Field(..., pattern=r"^[A-Z]{3}-\d{2}$")
    sale_codigo: str | None = Field(None, pattern=r"^[A-Z]{3}-\d{2}$", description="Solo en Sustitucion: el que sale")


# --- IRIS ---

class ArbitroCarga(BaseModel):
    nombre: str = Field(..., min_length=1, max_length=100)
    nacionalidad: str = CodigoEquipo


class AltaEntidadRequest(BaseModel):
    sede: str = Field(..., min_length=1, max_length=60, description="Ciudad")
    local: str = CodigoEquipo
    visitante: str = CodigoEquipo
    fecha: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$", description="AAAA-MM-DD HH:MM:SS")
    arbitro: ArbitroCarga


class JugadorIris(BaseModel):
    nombre: str = Field(..., min_length=1, max_length=100)
    nacionalidad: str = CodigoEquipo
    numero: int = Field(..., ge=1, le=99)
    posicion: POSICIONES


class EventoEntidadRequest(BaseModel):
    tipo: TIPOS_EVENTO
    minuto: int = Field(..., ge=1, le=130)
    jugador: JugadorIris


# --- InfluxDB ---

class PuntoEstadisticaCarga(BaseModel):
    equipo_id: str = CodigoEquipo
    sede: str = CodigoEquipo
    time: str = Field(..., description="ISO 8601 en UTC, p.ej. 2030-06-14T23:01:00Z")
    posesion_pct: float = Field(..., ge=0, le=100)
    pases_completados: int = Field(..., ge=0)
    tiros: int = Field(..., ge=0)


class EstadisticasCargaRequest(BaseModel):
    puntos: list[PuntoEstadisticaCarga] = Field(..., min_length=1, max_length=2000)


# Las 12 regiones del modelo del Hito 8 (tag `region` de la tabla `audiencia`).
REGIONES = Literal["AMERICA_SUR", "AMERICA_CENTRAL", "AMERICA_NORTE", "CARIBE", "EUROPA_OESTE", "EUROPA_ESTE", "EUROPA_NORTE",
                   "AFRICA_NORTE", "AFRICA_SUBSAHARIANA", "MEDIO_ORIENTE", "ASIA", "OCEANIA"]


class PuntoAudiencia(BaseModel):
    region: REGIONES
    time: str = Field(..., description="ISO 8601 en UTC")
    usuarios_conectados: int = Field(..., ge=0, le=50_000_000)


class AudienciaCargaRequest(BaseModel):
    puntos: list[PuntoAudiencia] = Field(..., min_length=1, max_length=2000)


class ComentarioLote(BaseModel):
    usuario_id: str = Field(..., min_length=1, max_length=32)
    usuario_nombre: str = Field(..., min_length=1, max_length=64)
    contenido: str = Field(..., min_length=1, max_length=280)
    clave_idempotencia: str = Field(..., min_length=1, max_length=64)


class ComentariosLoteRequest(BaseModel):
    comentarios: list[ComentarioLote] = Field(..., min_length=1, max_length=2000)


class UsuariosLoteRequest(BaseModel):
    usuarios: list[str] = Field(..., min_length=1, max_length=20000)
    rol: Literal["fan", "admin"] = "fan"


# --- MongoDB ---

class IncrementoJugador(BaseModel):
    jugador_id: str = Field(..., pattern=r"^[A-Z]{3}-\d{2}$")
    partidos_jugados: int = Field(0, ge=-50, le=50)
    goles: int = Field(0, ge=-50, le=50)
    asistencias: int = Field(0, ge=-50, le=50)
    tarjetas_amarillas: int = Field(0, ge=-50, le=50)
    tarjetas_rojas: int = Field(0, ge=-50, le=50)


class IncrementosRequest(BaseModel):
    incrementos: list[IncrementoJugador] = Field(..., min_length=1, max_length=200)


# --- Redis ---

class CacheCargaRequest(BaseModel):
    contenido: str = Field(..., min_length=1, max_length=4000)
    ttl_s: int = Field(60, ge=1, le=3600)


class SesionCargaRequest(BaseModel):
    rol: Literal["fan", "admin"]
    ttl_s: int = Field(1800, ge=60, le=86400)
    token: str | None = Field(None, min_length=16, max_length=128, description="Se guarda solo su sha256")


class VerificarSesionRequest(BaseModel):
    token: str = Field(..., min_length=1, max_length=128)
