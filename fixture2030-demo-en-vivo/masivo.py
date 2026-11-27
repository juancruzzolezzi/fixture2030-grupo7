# -*- coding: utf-8 -*-
"""
Volumen de un partido de Mundial para el simulador (demo en vivo, Grupo 7).

Las cifras salen de lo que el proyecto ya habia proyectado, no de cero:
  - Cassandra (Hito 6): hasta 300 comentarios/s por partido en un pico de gol, en particiones
    (partido, bloque de 5 minutos). Aca los comentarios se escriben a ese ritmo, en segundos REALES
    (el reloj del partido se comprime, la tasa de escritura no). Con mas intensidad se estresa la
    notebook por encima de lo proyectado.
  - InfluxDB (Hito 8): una muestra por segundo por equipo (`estadisticas`) y una por segundo por
    region (`audiencia`, 12 regiones): 14 puntos por segundo de partido, ~80.000 por partido.
  - Redis (Hito 7): cada hincha que comenta tiene su sesion (Hash con TTL de 30 min).

Los comentarios llegan de UNA region: LATAM (los hinchas, sus paises, idioma y nombres). Todo es
sintetico, con semilla fija por partido: no representa a personas reales.
"""

import random

# Pico de comentarios por segundo (real) segun la intensidad elegida.
INTENSIDADES = {1: "proyectada · pico ~300/s (Hito 6)", 3: "×3 · pico ~900/s", 10: "×10 · pico ~3.000/s (estrés)"}
HINCHAS_POR_PARTIDO = 25_000
LOTE_MAXIMO = 1000  # comentarios por request a /carga/partidos/{c}/comentarios/lote

# --- La region de los comentarios ----------------------------------------------------------
REGION = "LATAM"
# (codigo, nombre, idioma, peso en la hinchada, region de audiencia del Hito 8)
PAISES = [
    ("BRA", "Brasil", "pt", 24, "AMERICA_SUR"), ("MEX", "México", "es", 17, "AMERICA_NORTE"),
    ("ARG", "Argentina", "es", 12, "AMERICA_SUR"), ("COL", "Colombia", "es", 10, "AMERICA_SUR"),
    ("PER", "Perú", "es", 6, "AMERICA_SUR"), ("CHI", "Chile", "es", 6, "AMERICA_SUR"),
    ("VEN", "Venezuela", "es", 5, "AMERICA_SUR"), ("ECU", "Ecuador", "es", 4, "AMERICA_SUR"),
    ("URU", "Uruguay", "es", 3, "AMERICA_SUR"), ("PAR", "Paraguay", "es", 3, "AMERICA_SUR"),
    ("BOL", "Bolivia", "es", 2, "AMERICA_SUR"), ("GUA", "Guatemala", "es", 2, "AMERICA_CENTRAL"),
    ("CRC", "Costa Rica", "es", 2, "AMERICA_CENTRAL"), ("PAN", "Panamá", "es", 2, "AMERICA_CENTRAL"),
    ("DOM", "República Dominicana", "es", 2, "CARIBE"),
]
NOMBRES = {
    "es": ["Sofía", "Mateo", "Valentina", "Santiago", "Camila", "Matías", "Isabella", "Sebastián", "Lucía", "Diego",
           "Martina", "Nicolás", "Emilia", "Joaquín", "Renata", "Tomás", "Florencia", "Benjamín", "Daniela", "Facundo",
           "Mariana", "Andrés", "Paula", "Felipe", "Ximena", "Gabriel", "Agustina", "Leonardo", "Victoria", "Emiliano"],
    "pt": ["Ana", "João", "Maria", "Pedro", "Beatriz", "Lucas", "Júlia", "Gabriel", "Larissa", "Rafael", "Mariana",
           "Gustavo", "Camila", "Thiago", "Letícia", "Bruno", "Fernanda", "Matheus", "Isabela", "Felipe"],
}
EN_PORTUGUES = {"Alemania": "Alemanha", "Japón": "Japão", "España": "Espanha", "Marruecos": "Marrocos",
                "Uruguay": "Uruguai", "Colombia": "Colômbia", "Paraguay": "Paraguai"}

TEXTOS = {
    "es": {
        "previa": ["¡Ya estamos! Hoy juega {equipo}.", "Desde {pais} alentando, ¡vamos {equipo}!", "Qué nervios, arranca en un rato.",
                   "Lleno total en {ciudad}.", "Hoy se define mucho del grupo {grupo}."],
        "juego": ["Qué partido...", "Presiona mucho {equipo}.", "Falta la última puntada.", "Árbitro, ¿y eso?", "Lindo toque de {equipo}.",
                  "Hay que ordenarse atrás.", "Se viene el gol, se siente.", "Muy cortado el juego.", "{equipo} no la suelta.",
                  "Qué atajada del arquero.", "Pidan el VAR.", "Desde {pais} mirando, ¡qué nivel!", "Esto es Mundial, señores.",
                  "Le falta velocidad a {equipo}.", "Cambio ya, el 10 no está.", "¡Uff, pegó en el palo!", "Qué ambiente en {ciudad}."],
        "Gol": ["¡GOOOOOL de {equipo}!", "¡GOOOL! {jugador} al {minuto}'", "¡Qué golazo de {jugador}!", "{marcador} y a seguir.",
                "¡No lo puedo creer! {jugador}", "¡Grítalo {pais}! ¡GOL!", "Era cuestión de tiempo, ¡gol de {equipo}!"],
        "Amarilla": ["Amarilla para {jugador}, bien sacada.", "Exagerada la amarilla a {jugador}.", "Tarjeta merecida."],
        "Roja": ["¡ROJA a {jugador}! {equipo} se queda con 10.", "¡Expulsado! No puede ser.", "Bien echado {jugador}."],
        "Sustitucion": ["Entra {jugador}, a ver qué aporta.", "Buen cambio, faltaba frescura.", "¿Por qué lo saca?"],
        "entretiempo": ["Entretiempo: {marcador}.", "Hay que mejorar en el segundo tiempo.", "Buen primer tiempo de {equipo}."],
        "final": ["¡Terminó! {marcador}.", "Partidazo en {ciudad}.", "Gran resultado para {equipo}.", "Qué Mundial estamos viendo."],
    },
    "pt": {
        "previa": ["Bora, {equipo}!", "Torcendo daqui do {pais}!", "Que nervoso, já vai começar.", "Estádio lotado em {ciudad}."],
        "juego": ["Que jogo!", "O {equipo} pressiona muito.", "Falta capricho no último passe.", "Juiz, e isso?", "Que defesa do goleiro!",
                  "Chama o VAR!", "Vai sair gol, tô sentindo.", "Jogo truncado demais.", "Assistindo do {pais}, que nível!",
                  "Isso é Copa do Mundo!", "Na trave! Uff.", "O {equipo} não solta a bola."],
        "Gol": ["GOOOOOL do {equipo}!", "GOL! {jugador} aos {minuto}'", "Que golaço de {jugador}!", "{marcador} e segue o jogo!",
                "Não acredito! {jugador}!", "Grita, {pais}! GOL!"],
        "Amarilla": ["Amarelo para {jugador}, justo.", "Exagerado esse amarelo."],
        "Roja": ["VERMELHO para {jugador}! {equipo} com 10.", "Expulso! Não pode ser."],
        "Sustitucion": ["Entra {jugador}, vamos ver.", "Boa troca, precisava de fôlego."],
        "entretiempo": ["Intervalo: {marcador}.", "Tem que melhorar no segundo tempo."],
        "final": ["Acabou! {marcador}.", "Jogaço em {ciudad}.", "Que Copa do Mundo!"],
    },
}

# --- Audiencia por region (tabla audiencia del Hito 8) ---------------------------------------
REGIONES_AUDIENCIA = ["AMERICA_SUR", "AMERICA_CENTRAL", "AMERICA_NORTE", "CARIBE", "EUROPA_OESTE", "EUROPA_ESTE", "EUROPA_NORTE",
                      "AFRICA_NORTE", "AFRICA_SUBSAHARIANA", "MEDIO_ORIENTE", "ASIA", "OCEANIA"]
AUDIENCIA_BASE = {"AMERICA_SUR": 2_200_000, "AMERICA_CENTRAL": 450_000, "AMERICA_NORTE": 1_400_000, "CARIBE": 300_000,
                  "EUROPA_OESTE": 900_000, "EUROPA_ESTE": 250_000, "EUROPA_NORTE": 200_000, "AFRICA_NORTE": 350_000,
                  "AFRICA_SUBSAHARIANA": 400_000, "MEDIO_ORIENTE": 300_000, "ASIA": 800_000, "OCEANIA": 80_000}
REGION_DE_EQUIPO = {"URU": "AMERICA_SUR", "ARG": "AMERICA_SUR", "COL": "AMERICA_SUR", "PAR": "AMERICA_SUR", "BRA": "AMERICA_SUR",
                    "MEX": "AMERICA_NORTE", "ESP": "EUROPA_OESTE", "POR": "EUROPA_OESTE", "ALE": "EUROPA_OESTE",
                    "SEN": "AFRICA_SUBSAHARIANA", "MAR": "AFRICA_NORTE", "JAP": "ASIA"}
PICO_POR_EVENTO = {"Gol": 270, "Roja": 120, "Amarilla": 30, "Sustitucion": 10}


class Hinchada:
    """Los hinchas LATAM de un partido: 25.000 identidades sinteticas, repartidas por pais. Los paises de
    los equipos que juegan pesan el triple. Pocos hinchas comentan mucho y muchos comentan poco."""

    def __init__(self, codigo: str, equipos: tuple[str, str]):
        self.numero = codigo[-3:]
        pesos = [peso * (3 if cod in equipos else 1) for cod, _, _, peso, _ in PAISES]
        total = sum(pesos)
        self.pesos = pesos
        self.cupos = {PAISES[i][0]: max(50, round(HINCHAS_POR_PARTIDO * p / total)) for i, p in enumerate(pesos)}

    def usuario(self, rng: random.Random) -> dict:
        i = rng.choices(range(len(PAISES)), weights=self.pesos)[0]
        cod, nombre_pais, idioma, _, region = PAISES[i]
        k = int(self.cupos[cod] * rng.random() ** 2.2)  # cola larga: los primeros comentan mucho mas
        semilla = random.Random(f"{cod}|{k}")
        nombre = f"{semilla.choice(NOMBRES[idioma])} {semilla.choice('ABCDEFGHIJLMNOPRSTV')}."
        return {"usuario_id": f"h{self.numero}-{cod.lower()}-{k:05d}", "usuario_nombre": nombre, "pais": cod,
                "pais_nombre": nombre_pais, "idioma": idioma}


def nombre_equipo(nombre: str, idioma: str) -> str:
    return EN_PORTUGUES.get(nombre, nombre) if idioma == "pt" else nombre


def tasa_comentarios(minuto: int, eventos: list[dict], rng: random.Random) -> float:
    """Comentarios por segundo real en ese minuto, con intensidad 1: base que crece con el partido y
    picos que decaen despues de cada evento (un gol lleva la tasa a ~300/s, la proyeccion del Hito 6)."""
    tasa = 30 + 25 * min(minuto, 90) / 90 + (80 if minuto == 1 else 0)
    for ev in eventos:
        if ev["minuto"] <= minuto:
            tasa += PICO_POR_EVENTO.get(ev["tipo"], 0) * 0.55 ** (minuto - ev["minuto"])
    return tasa * rng.uniform(0.85, 1.15)


def texto(momento: str, idioma: str, rng: random.Random, **datos) -> str:
    plantilla = rng.choice(TEXTOS[idioma].get(momento) or TEXTOS[idioma]["juego"])
    return plantilla.format(**datos)[:280]


def audiencia(minuto: int, segundo: int, equipos: tuple[str, str], ultimo_gol: int | None, rng: random.Random) -> dict[str, int]:
    """Usuarios conectados por region en un segundo: rampa al empezar, baja en el entretiempo, sube al final
    y salta un 12% con cada gol. Las regiones de los dos equipos tienen el doble de publico."""
    curva = min(1.0, 0.7 + 0.03 * minuto) * (1.1 if minuto >= 80 else 1.0)
    if ultimo_gol is not None and 0 <= minuto - ultimo_gol <= 4:
        curva *= 1 + 0.12 * 0.6 ** (minuto - ultimo_gol)
    propias = {REGION_DE_EQUIPO.get(e) for e in equipos}
    return {r: int(AUDIENCIA_BASE[r] * (2 if r in propias else 1) * curva * (1 + 0.01 * rng.gauss(0, 1) + 0.002 * segundo))
            for r in REGIONES_AUDIENCIA}
