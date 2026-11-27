# -*- coding: utf-8 -*-
"""
Rutas /carga (solo admin): alta y desarrollo de un partido, una base por ruta.
Contra la API real y las seis bases, como el resto de las pruebas. Usa un partido
propio de las pruebas (F2030-199) y lo borra al terminar, aunque falle algo.

Requiere API_TOKEN_CARGA en el .env de la API (se lee de ahi si no esta en el entorno).
Uso: pytest tests/integration/test_carga.py -v
"""

import os
import time
from pathlib import Path

import httpx
import pytest

BASE_URL = os.environ.get("API_BASE_URL", "http://localhost:8000")
PARTIDO = "F2030-199"
BLOQUE = "203006151800"
USUARIO = "prueba-carga-01"


def _token() -> str:
    if os.environ.get("API_TOKEN_CARGA"):
        return os.environ["API_TOKEN_CARGA"]
    env = Path(__file__).resolve().parents[2] / ".env"
    for linea in env.read_text(encoding="utf-8").splitlines() if env.exists() else []:
        if linea.startswith("API_TOKEN_CARGA="):
            return linea.split("=", 1)[1].strip()
    return ""


@pytest.fixture(scope="module")
def admin():
    token = _token()
    if not token:
        pytest.skip("Sin API_TOKEN_CARGA: la carga esta deshabilitada en esta API.")
    with httpx.Client(base_url=BASE_URL, timeout=10, headers={"X-Token-Carga": token}) as c:
        yield c
        # Limpieza: todo lo que estas pruebas pudieran haber dejado.
        c.delete(f"/carga/partidos/{PARTIDO}")
        c.delete(f"/carga/partidos/{PARTIDO}/entidad-compleja")
        c.delete(f"/carga/partidos/{PARTIDO}/comentarios", params={"bloque_horario": BLOQUE})
        c.delete(f"/carga/usuarios/{USUARIO}/comentarios")
        c.delete(f"/carga/sesiones/{USUARIO}")
        c.delete(f"/partidos/{PARTIDO}/cache")


@pytest.fixture(scope="module")
def publico():
    with httpx.Client(base_url=BASE_URL, timeout=10) as c:
        yield c


ALTA = {"fecha": "2030-06-15", "grupo": "C",
        "sede": {"codigo": "LIS", "nombre": "Estádio da Luz", "ciudad": "Lisboa", "pais": "Portugal"},
        "equipo_a": {"codigo": "POR", "nombre": "Portugal", "confederacion": "UEFA"},
        "equipo_b": {"codigo": "SEN", "nombre": "Senegal", "confederacion": "CAF"}}


def test_sin_token_o_con_token_incorrecto_es_401(publico):
    for headers in ({}, {"X-Token-Carga": "no-es-el-token"}):
        r = publico.request("DELETE", f"/carga/partidos/{PARTIDO}", headers=headers)
        assert r.status_code in (401, 503)  # 503 si la API no tiene token configurado
        assert r.json()["error"]["tipo"] in ("no_autorizado", "carga_deshabilitada")


def test_codigo_de_partido_invalido_es_400(admin):
    r = admin.put("/carga/partidos/PARTIDO-1", json=ALTA)
    assert r.status_code == 400
    assert r.json()["error"]["tipo"] == "validacion"


def test_grafo_alta_convocados_evento_y_baja(admin, publico):
    assert admin.put(f"/carga/partidos/{PARTIDO}", json=ALTA).status_code == 200
    r = publico.get(f"/partidos/{PARTIDO}")
    assert r.status_code == 200 and r.json()["equipo_a"] == "POR" and r.json()["sede_ciudad"] == "Lisboa"

    jugador = {"codigo": "POR-07", "nombre": "Prueba", "apellido": "Carga", "dorsal": 7, "posicion": "Delantero", "equipo": "POR"}
    r = admin.put(f"/carga/partidos/{PARTIDO}/convocados", json={"jugadores": [jugador]})
    assert r.status_code == 200 and r.json()["jugadores"] == 1

    evento = {"tipo": "Gol", "minuto": 12, "jugador_codigo": "POR-07"}
    assert admin.put(f"/carga/partidos/{PARTIDO}/eventos/EVT-{PARTIDO}-01", json=evento).status_code == 200
    # Idempotente: repetir el mismo evento no lo duplica.
    assert admin.put(f"/carga/partidos/{PARTIDO}/eventos/EVT-{PARTIDO}-01", json=evento).status_code == 200
    items = publico.get(f"/partidos/{PARTIDO}/eventos").json()["items"]
    assert [(e["tipo"], e["minuto"], e["jugador_codigo"]) for e in items] == [("Gol", 12, "POR-07")]

    r = admin.put(f"/carga/partidos/{PARTIDO}/eventos/EVT-{PARTIDO}-02", json={**evento, "jugador_codigo": "POR-98"})
    assert r.status_code == 404
    r = admin.put(f"/carga/partidos/{PARTIDO}/eventos/EVT-{PARTIDO}-03", json={**evento, "tipo": "Penal"})
    assert r.status_code == 422  # el tipo se valida contra la lista de FastAPI

    r = admin.delete(f"/carga/partidos/{PARTIDO}")
    assert r.status_code == 200 and r.json() == {"codigo": PARTIDO, "eventos_borrados": 1, "partido_borrado": True}
    assert publico.get(f"/partidos/{PARTIDO}").status_code == 404


def test_iris_nace_pendiente_y_finalizado_no_admite_eventos(admin, publico):
    alta = {"sede": "Lisboa", "local": "POR", "visitante": "SEN", "fecha": "2030-06-15 18:00:00",
            "arbitro": {"nombre": "Laura Conti", "nacionalidad": "ITA"}}
    r = admin.put(f"/carga/partidos/{PARTIDO}/entidad-compleja", json=alta)
    assert r.status_code == 201 and r.json()["estado"] == "Pendiente"
    assert admin.put(f"/carga/partidos/{PARTIDO}/entidad-compleja", json=alta).status_code == 409

    evento = {"tipo": "Gol", "minuto": 12, "jugador": {"nombre": "Prueba Carga", "nacionalidad": "POR", "numero": 7, "posicion": "Delantero"}}
    r = admin.post(f"/carga/partidos/{PARTIDO}/entidad-compleja/eventos", json=evento)
    assert r.status_code == 201 and r.json()["eventos"] == 1
    detalle = publico.get(f"/partidos/{PARTIDO}/entidad-compleja").json()
    assert detalle["estado"] == "Pendiente" and detalle["arbitro"] == "Laura Conti" and len(detalle["eventos"]) == 1

    for estado in ("EnJuego", "Finalizado"):  # por la ruta publica de siempre (maquina de estados)
        assert publico.patch(f"/partidos/{PARTIDO}/estado", json={"nuevo_estado": estado}).status_code == 200
    r = admin.post(f"/carga/partidos/{PARTIDO}/entidad-compleja/eventos", json=evento)
    assert r.status_code == 409 and r.json()["error"]["tipo"] == "conflicto"

    assert admin.delete(f"/carga/partidos/{PARTIDO}/entidad-compleja").json()["borrado"] is True
    assert publico.get(f"/partidos/{PARTIDO}/entidad-compleja").status_code == 404
    assert admin.post(f"/carga/partidos/{PARTIDO}/entidad-compleja/eventos", json=evento).status_code == 404


def test_influx_escribe_y_el_mismo_punto_se_pisa(admin, publico):
    punto = {"equipo_id": "POR", "sede": "LIS", "time": "2030-06-15T18:01:00Z", "posesion_pct": 55.5, "pases_completados": 9, "tiros": 1}
    assert admin.post(f"/carga/partidos/{PARTIDO}/estadisticas", json={"puntos": [punto]}).json()["escritos"] == 1
    assert admin.post(f"/carga/partidos/{PARTIDO}/estadisticas", json={"puntos": [{**punto, "posesion_pct": 57.0}]}).status_code == 200
    ventana = {"equipo_id": "POR", "desde": "2030-06-15T18:01:00Z", "hasta": "2030-06-15T18:02:00Z"}
    # Con no_sync InfluxDB confirma antes de guardar el WAL: el punto se puede leer al rato (~1 s).
    for _ in range(15):
        items = publico.get(f"/partidos/{PARTIDO}/estadisticas", params=ventana).json()["items"]
        if items and items[0]["posesion_pct"] == 57.0:
            break
        time.sleep(0.2)
    assert len(items) == 1 and items[0]["posesion_pct"] == 57.0
    r = admin.post(f"/carga/partidos/{PARTIDO}/estadisticas", json={"puntos": [{**punto, "time": "ayer"}]})
    assert r.status_code == 400


def test_mongo_suma_y_resta_estadisticas(admin, publico):
    antes = publico.get("/jugadores/POR-07").json()["estadisticas"]["goles"]
    r = admin.post("/carga/jugadores/estadisticas", json={"incrementos": [{"jugador_id": "POR-07", "goles": 2}, {"jugador_id": "POR-98", "goles": 1}]})
    assert r.status_code == 200 and r.json() == {"modificados": 1, "no_encontrados": ["POR-98"]}
    assert publico.get("/jugadores/POR-07").json()["estadisticas"]["goles"] == antes + 2
    admin.post("/carga/jugadores/estadisticas", json={"incrementos": [{"jugador_id": "POR-07", "goles": -2}]})
    assert publico.get("/jugadores/POR-07").json()["estadisticas"]["goles"] == antes


def test_redis_cache_y_sesion_con_token_hasheado(admin, publico):
    assert admin.put(f"/carga/partidos/{PARTIDO}/cache", json={"contenido": '{"goles_a": 1}', "ttl_s": 30}).status_code == 200
    assert publico.get(f"/partidos/{PARTIDO}/cache").json()["contenido"] == '{"goles_a": 1}'

    token = "token-de-prueba-0123456789"
    assert admin.put(f"/carga/sesiones/{USUARIO}", json={"rol": "admin", "token": token}).status_code == 200
    sesion = publico.get(f"/sesiones/{USUARIO}").json()
    assert sesion["rol"] == "admin" and "token" not in sesion and sesion["segundos_restantes"] > 1700
    assert admin.post(f"/carga/sesiones/{USUARIO}/verificar", json={"token": token}).json()["valida"] is True
    assert admin.post(f"/carga/sesiones/{USUARIO}/verificar", json={"token": "otro"}).json()["valida"] is False
    assert admin.post(f"/carga/sesiones/{USUARIO}/actividad").json()["paginas_vistas"] == 3  # 1 + verificar + actividad
    assert admin.delete(f"/carga/sesiones/{USUARIO}").json()["habia_valor"] is True
    assert publico.get(f"/sesiones/{USUARIO}").status_code == 404
    assert admin.post(f"/carga/sesiones/{USUARIO}/actividad").status_code == 404


def test_cassandra_borra_la_particion_completa(admin, publico):
    comentario = {"usuario_id": USUARIO, "usuario_nombre": "Prueba", "contenido": "hola", "clave_idempotencia": "prueba-carga-1"}
    assert publico.post(f"/partidos/{PARTIDO}/comentarios", params={"bloque_horario": BLOQUE}, json=comentario).status_code == 201
    leer = {"bloque_horario": BLOQUE, "limite": 10}
    assert len(publico.get(f"/partidos/{PARTIDO}/comentarios", params=leer).json()["items"]) == 1
    assert admin.delete(f"/carga/partidos/{PARTIDO}/comentarios", params={"bloque_horario": BLOQUE}).status_code == 200
    assert publico.get(f"/partidos/{PARTIDO}/comentarios", params=leer).json()["items"] == []
    assert admin.delete(f"/carga/usuarios/{USUARIO}/comentarios").status_code == 200


# --- Carga masiva (picos de un partido) ---

def test_lote_de_comentarios_en_una_particion_y_su_limpieza(admin, publico):
    usuarios = [f"prueba-lote-{i:03d}" for i in range(300)]
    lote = {"comentarios": [{"usuario_id": u, "usuario_nombre": "Prueba", "contenido": f"comentario {i}",
                             "clave_idempotencia": f"lote-{i}"} for i, u in enumerate(usuarios)]}
    r = admin.post(f"/carga/partidos/{PARTIDO}/comentarios/lote", params={"bloque_horario": BLOQUE}, json=lote)
    assert r.status_code == 200
    assert r.json()["en_comentarios_por_bloque"] == 300 and r.json()["en_comentarios_por_usuario"] == 300
    # Reintentar el mismo lote (mismas claves) no agrega filas a la particion: el id sale de la clave.
    admin.post(f"/carga/partidos/{PARTIDO}/comentarios/lote", params={"bloque_horario": BLOQUE}, json=lote)
    leidos = publico.get(f"/partidos/{PARTIDO}/comentarios", params={"bloque_horario": BLOQUE, "limite": 100}).json()["items"]
    assert len(leidos) == 100  # el limite maximo de la lectura; la particion tiene mas
    assert admin.post("/carga/usuarios/comentarios/borrar", json={"usuarios": usuarios}).json()["particiones_borradas"] == 300
    admin.delete(f"/carga/partidos/{PARTIDO}/comentarios", params={"bloque_horario": BLOQUE})
    assert publico.get(f"/partidos/{PARTIDO}/comentarios", params={"bloque_horario": BLOQUE, "limite": 5}).json()["items"] == []


def test_lote_sin_token_es_401_y_lote_vacio_es_422(admin, publico):
    cuerpo = {"comentarios": [{"usuario_id": "x", "usuario_nombre": "x", "contenido": "x", "clave_idempotencia": "x"}]}
    r = publico.post(f"/carga/partidos/{PARTIDO}/comentarios/lote", params={"bloque_horario": BLOQUE}, json=cuerpo)
    assert r.status_code in (401, 503)
    r = admin.post(f"/carga/partidos/{PARTIDO}/comentarios/lote", params={"bloque_horario": BLOQUE}, json={"comentarios": []})
    assert r.status_code == 422


def test_actividad_de_sesiones_en_lote(admin, publico):
    usuarios = [f"prueba-ses-{i:03d}" for i in range(50)]
    assert admin.post("/carga/sesiones/actividad", json={"usuarios": usuarios}).json()["sesiones"] == 50
    assert admin.post("/carga/sesiones/actividad", json={"usuarios": usuarios[:10]}).status_code == 200
    s0 = publico.get(f"/sesiones/{usuarios[0]}").json()
    assert s0["rol"] == "fan" and s0["paginas_vistas"] == 2 and s0["segundos_restantes"] > 1700
    assert publico.get(f"/sesiones/{usuarios[-1]}").json()["paginas_vistas"] == 1
    assert admin.post("/carga/sesiones/borrar", json={"usuarios": usuarios}).json()["borradas"] == 50
    assert publico.get(f"/sesiones/{usuarios[0]}").status_code == 404


def test_audiencia_por_region_y_estadisticas_por_minuto(admin, publico):
    aud = [{"region": r, "time": f"2030-06-15T20:01:{s:02d}Z", "usuarios_conectados": 1000 * (i + 1) + s}
           for i, r in enumerate(("AMERICA_SUR", "CARIBE")) for s in range(60)]
    assert admin.post(f"/carga/partidos/{PARTIDO}/audiencia", json={"puntos": aud}).json()["escritos"] == 120
    r = admin.post(f"/carga/partidos/{PARTIDO}/audiencia", json={"puntos": [{**aud[0], "region": "LATAM"}]})
    assert r.status_code == 422  # solo las 12 regiones del modelo del Hito 8
    est = [{"equipo_id": "POR", "sede": "LIS", "time": f"2030-06-15T20:02:{s:02d}Z", "posesion_pct": 40 + s % 20,
            "pases_completados": s, "tiros": s // 30} for s in range(60)]
    assert admin.post(f"/carga/partidos/{PARTIDO}/estadisticas", json={"puntos": est}).json()["escritos"] == 60
    # Otra hora que las demas pruebas: InfluxDB no borra puntos, asi que cada prueba usa su propia ventana.
    ventana = {"desde": "2030-06-15T20:00:00Z", "hasta": "2030-06-15T20:10:00Z"}
    for _ in range(15):  # no_sync: se ve al rato
        regiones = publico.get(f"/partidos/{PARTIDO}/audiencia", params=ventana).json()["items"]
        minutos = publico.get(f"/partidos/{PARTIDO}/estadisticas/por-minuto", params={**ventana, "equipo_id": "POR"}).json()["items"]
        if len(regiones) == 2 and any(m["muestras"] == 60 for m in minutos):
            break
        time.sleep(0.2)
    assert [x["region"] for x in regiones] == ["CARIBE", "AMERICA_SUR"] and regiones[0]["pico"] == 2059
    minuto = next(m for m in minutos if m["muestras"] == 60)
    assert minuto["pases_completados"] == 59 and minuto["tiros"] == 1  # MAX de los contadores, no SUM
    assert abs(minuto["posesion_pct"] - sum(40 + s % 20 for s in range(60)) / 60) < 0.01  # AVG de la muestra
