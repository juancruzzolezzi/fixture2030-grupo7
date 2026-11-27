# -*- coding: utf-8 -*-
"""
Adaptador de Neo4j (RF4, 5.6). Cypher parametrizado unicamente: nunca se
arma una sentencia concatenando texto recibido del consumidor (restriccion
"Diseño" de la consigna).

Reutiliza el modelo del Hito 5: (Jugador)-[:PERTENECE_A]->(Equipo),
(Equipo)-[:DISPUTA]->(Partido)-[:SE_JUEGA_EN]->(Sede), y
(Jugador)-[:PROTAGONIZA]->(Evento)-[:OCURRE_EN]->(Partido).
"""

from neo4j import GraphDatabase
from neo4j.exceptions import AuthError, Neo4jError, ServiceUnavailable

from app.config import settings
from app.errors import DependenciaNoDisponible, ErrorInterno

_driver = None


def _driver_activo():
    global _driver
    if _driver is None:
        _driver = GraphDatabase.driver(
            settings.neo4j.uri,
            auth=(settings.neo4j.usuario, settings.neo4j.password),
            connection_timeout=settings.neo4j.timeout_s,
            connection_acquisition_timeout=settings.neo4j.timeout_s,  # default del driver: 60 s
        )
    return _driver


def _traducir(exc: Exception, contexto: str):
    # Antes cualquier error (incluso una password incorrecta) decia "no respondio a tiempo".
    if isinstance(exc, AuthError):
        raise DependenciaNoDisponible("Neo4j rechazo las credenciales de la API.", detalle_interno=f"{contexto}: {exc!r}") from exc
    if isinstance(exc, (ServiceUnavailable, Neo4jError)):
        raise DependenciaNoDisponible(
            "Neo4j no esta disponible.",
            detalle_interno=f"{contexto}: {exc!r}",
        ) from exc
    raise ErrorInterno("Fallo inesperado consultando Neo4j.", detalle_interno=f"{contexto}: {exc!r}") from exc


def obtener_partido(codigo: str) -> dict | None:
    """Partido + los dos equipos que lo disputan + sede (RNF13: un salto por relacion)."""
    consulta = """
    MATCH (a:Equipo)-[ra:DISPUTA]->(p:Partido {codigo: $codigo})<-[rb:DISPUTA]-(b:Equipo)
    WHERE ra.condicion = 'A' AND rb.condicion = 'B'
    OPTIONAL MATCH (p)-[:SE_JUEGA_EN]->(s:Sede)
    RETURN p.codigo AS codigo, p.fecha AS fecha, p.fase AS fase,
           a.codigo AS equipo_a, a.nombre AS equipo_a_nombre,
           b.codigo AS equipo_b, b.nombre AS equipo_b_nombre,
           s.nombre AS sede, s.ciudad AS sede_ciudad
    """
    try:
        with _driver_activo().session() as sesion:
            registro = sesion.run(consulta, codigo=codigo).single()
            if registro is None:
                return None
            datos = dict(registro)
            if datos.get("fecha") is not None:
                datos["fecha"] = str(datos["fecha"])  # neo4j.time.Date -> "AAAA-MM-DD" para el schema de salida
            return datos
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"obtener_partido({codigo})")


def listar_eventos_de_partido(codigo: str, limite: int) -> list[dict]:
    """Recorrido de dos relaciones consecutivas (RF4): partido<-ocurre_en-evento-protagoniza-jugador."""
    consulta = """
    MATCH (p:Partido {codigo: $codigo})<-[:OCURRE_EN]-(ev:Evento)<-[:PROTAGONIZA]-(j:Jugador)
    RETURN ev.codigo AS codigo, ev.tipo AS tipo, ev.minuto AS minuto,
           j.codigo AS jugador_codigo, j.nombre AS jugador_nombre, j.apellido AS jugador_apellido
    ORDER BY ev.minuto ASC
    LIMIT $limite
    """
    try:
        with _driver_activo().session() as sesion:
            return [dict(r) for r in sesion.run(consulta, codigo=codigo, limite=limite)]
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"listar_eventos_de_partido({codigo})")


def existe_partido(codigo: str) -> bool:
    consulta = "MATCH (p:Partido {codigo: $codigo}) RETURN count(p) AS c"
    try:
        with _driver_activo().session() as sesion:
            return sesion.run(consulta, codigo=codigo).single()["c"] > 0
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"existe_partido({codigo})")


def verificar_conectividad() -> bool:
    try:
        _driver_activo().verify_connectivity()
        return True
    except Exception:  # noqa: BLE001
        return False

# --- Carga (rutas /carga, solo admin) ----------------------------------------------
# Mismo modelo del Hito 5. MERGE por clave de negocio: repetir la misma carga no duplica (RF19).

def alta_partido(codigo: str, d: dict) -> None:
    consulta = """
    MERGE (a:Equipo {codigo: $a}) ON CREATE SET a.nombre = $a_nombre, a.confederacion = $a_conf
    MERGE (b:Equipo {codigo: $b}) ON CREATE SET b.nombre = $b_nombre, b.confederacion = $b_conf
    MERGE (s:Sede {codigo: $sede}) ON CREATE SET s.nombre = $sede_nombre, s.ciudad = $sede_ciudad, s.pais = $sede_pais
    MERGE (p:Partido {codigo: $codigo})
    SET p.fecha = date($fecha), p.fase = $fase, p.grupo = $grupo
    MERGE (p)-[:SE_JUEGA_EN]->(s)
    MERGE (a)-[ra:DISPUTA]->(p) SET ra.condicion = 'A'
    MERGE (b)-[rb:DISPUTA]->(p) SET rb.condicion = 'B'
    """
    try:
        with _driver_activo().session() as sesion:
            sesion.run(consulta, codigo=codigo, **d).consume()
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"alta_partido({codigo})")


def cargar_convocados(codigo: str, jugadores: list[dict]) -> int:
    """Los jugadores ya existentes no se pisan (ON CREATE): el dato maestro es el de MongoDB."""
    consulta = """
    UNWIND $jugadores AS j
    MERGE (x:Jugador {codigo: j.codigo})
      ON CREATE SET x.nombre = j.nombre, x.apellido = j.apellido, x.dorsal = j.dorsal, x.posicion = j.posicion
    WITH x, j
    MATCH (e:Equipo {codigo: j.equipo})
    MERGE (x)-[:PERTENECE_A]->(e)
    RETURN count(x) AS n
    """
    try:
        with _driver_activo().session() as sesion:
            return sesion.run(consulta, jugadores=jugadores).single()["n"]
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"cargar_convocados({codigo})")


def registrar_evento(codigo: str, evento_codigo: str, tipo: str, minuto: int, jugador_codigo: str, sale_codigo: str | None) -> bool:
    """False si no existe el partido o el jugador (la ruta responde 404)."""
    consulta = """
    MATCH (p:Partido {codigo: $codigo}), (j:Jugador {codigo: $jugador})
    MERGE (ev:Evento {codigo: $evento})
    SET ev.tipo = $tipo, ev.minuto = $minuto, ev.sale = $sale
    MERGE (ev)-[:OCURRE_EN]->(p)
    MERGE (j)-[:PROTAGONIZA]->(ev)
    RETURN count(ev) AS n
    """
    try:
        with _driver_activo().session() as sesion:
            registro = sesion.run(consulta, codigo=codigo, jugador=jugador_codigo, evento=evento_codigo, tipo=tipo,
                                  minuto=minuto, sale=sale_codigo).single()
            return bool(registro and registro["n"])
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"registrar_evento({codigo},{evento_codigo})")


def borrar_partido(codigo: str) -> dict:
    """Borra los eventos del partido y el partido. Equipos, sede y jugadores quedan (los usan otros partidos)."""
    try:
        with _driver_activo().session() as sesion:
            eventos = sesion.run("MATCH (ev:Evento)-[:OCURRE_EN]->(:Partido {codigo: $codigo}) "
                                 "DETACH DELETE ev RETURN count(ev) AS n", codigo=codigo).single()["n"]
            partido = sesion.run("MATCH (p:Partido {codigo: $codigo}) DETACH DELETE p RETURN count(p) AS n",
                                 codigo=codigo).single()["n"]
            return {"eventos_borrados": eventos, "partido_borrado": partido > 0}
    except Exception as exc:  # noqa: BLE001
        _traducir(exc, f"borrar_partido({codigo})")
