# Contratos y errores

El contrato completo (rutas, parametros, schemas, codigos) vive en
`openapi/openapi.yaml`, generado desde la propia aplicacion FastAPI (no
escrito a mano aparte: `scripts/exportar_openapi.py` lo vuelca a archivo
despues de cada cambio, para que nunca describa un endpoint que no existe).
Con la API corriendo, Swagger UI queda en `http://localhost:8000/docs`.

## Mapa de endpoints

| Ruta | Metodo | Fuente | Operacion | Caso de uso |
|---|---|---|---|---|
| `/equipos` | GET | MongoDB | Listar con filtro/paginado | 1 |
| `/equipos/{codigo}` | GET | MongoDB | Recuperar por clave | 1 |
| `/equipos/{codigo}/jugadores` | GET | MongoDB | Listar con filtro/paginado | 1 |
| `/jugadores/{codigo}` | GET | MongoDB | Recuperar por clave | 1 |
| `/partidos/{codigo}` | GET | Neo4j | Patron de grafo | 2 |
| `/partidos/{codigo}/eventos` | GET | Neo4j | Recorrido de 2 relaciones | 2 |
| `/partidos/{codigo}/comentarios` | GET | Cassandra | Lectura por particion | 3 |
| `/partidos/{codigo}/comentarios` | POST | Cassandra | Creacion idempotente | 3 |
| `/sesiones/{usuario_id}` | GET | Redis | Lectura de Hash + TTL | 4 |
| `/partidos/{codigo}/cache` | GET | Redis | Lectura de String | 4 |
| `/partidos/{codigo}/cache` | DELETE | Redis | Invalidacion idempotente | 4 |
| `/partidos/{codigo}/estadisticas` | GET | InfluxDB | Ventana temporal | 5 |
| `/partidos/{codigo}/estadisticas/agregacion` | GET | InfluxDB | Agregacion validada | 5 |
| `/partidos/{codigo}/entidad-compleja` | GET | IRIS | Objeto navegado | 6 |
| `/partidos/{codigo}/estado` | PATCH | IRIS | Transicion de estado | 6 |
| `/partidos/{codigo}/estadisticas/por-minuto` | GET | InfluxDB | Serie resumida por minuto (`date_bin`: AVG de la muestra, MAX de los contadores) | 5 |
| `/partidos/{codigo}/audiencia` | GET | InfluxDB | Pico (MAX) y promedio (AVG) de usuarios por region (PA5 del Hito 8) | 5 |
| `/salud` | GET | las 6 | Conectividad real | — |

### Rutas de carga (solo admin, header `X-Token-Carga`)

Agregadas para la demo en vivo: completan el ciclo de un partido (alta y desarrollo) sin
saltear la API. Igual que las lecturas, cada ruta termina en **una** base. Sin
`API_TOKEN_CARGA` en el `.env` responden 503 (`carga_deshabilitada`) y la API queda de solo
lectura; sin el header, o con otro token, 401 (`no_autorizado`).

| Ruta | Metodo | Fuente | Operacion |
|---|---|---|---|
| `/carga/partidos/{codigo}` | PUT | Neo4j | Alta del partido: equipos, sede y relaciones (`MERGE`) |
| `/carga/partidos/{codigo}/convocados` | PUT | Neo4j | `(:Jugador)-[:PERTENECE_A]->(:Equipo)` con el `_id` de MongoDB |
| `/carga/partidos/{codigo}/eventos/{evento}` | PUT | Neo4j | Evento con su protagonista (idempotente por codigo) |
| `/carga/partidos/{codigo}` | DELETE | Neo4j | Borra el partido y sus eventos |
| `/carga/partidos/{codigo}/entidad-compleja` | PUT | IRIS | Alta del objeto: nace `Pendiente` (409 si ya existe) |
| `/carga/partidos/{codigo}/entidad-compleja/eventos` | POST | IRIS | Evento hijo del partido (409 si esta `Finalizado`) |
| `/carga/partidos/{codigo}/entidad-compleja` | DELETE | IRIS | `%DeleteId` (borra tambien los eventos) |
| `/carga/partidos/{codigo}/estadisticas` | POST | InfluxDB | Puntos en line protocol (`no_sync`); el mismo punto se pisa |
| `/carga/jugadores/estadisticas` | POST | MongoDB | `$inc` en un `bulkWrite` (negativos para deshacer) |
| `/carga/partidos/{codigo}/cache` | PUT | Redis | `SET ... EX ttl_s` |
| `/carga/sesiones/{usuario_id}` | PUT / DELETE | Redis | Crear (Hash + `EXPIRE`, token guardado como sha256) o cerrar una sesion |
| `/carga/sesiones/{usuario_id}/actividad` | POST | Redis | Suma una pagina y renueva los 30 min |
| `/carga/sesiones/{usuario_id}/verificar` | POST | Redis | Compara el token con el hash; si coincide, renueva |
| `/carga/partidos/{codigo}/comentarios` | DELETE | Cassandra | Borra la particion `(partido_id, bloque_horario)` completa |
| `/carga/usuarios/{usuario_id}/comentarios` | DELETE | Cassandra | Borra la particion de `comentarios_por_usuario` |
| `/carga/partidos/{codigo}/comentarios/lote` | POST | Cassandra | Hasta 2.000 comentarios en una particion `(partido, bloque)`: sentencias preparadas con `execute_concurrent` (64 en vuelo), en las dos tablas |
| `/carga/usuarios/comentarios/borrar` | POST | Cassandra | Borra la vista por usuario de hasta 20.000 usuarios, en paralelo |
| `/carga/sesiones/actividad` | POST | Redis | Actividad de hasta 20.000 usuarios en un pipeline (crea la sesion si no existe y renueva el TTL) |
| `/carga/sesiones/borrar` | POST | Redis | `DEL` de muchas sesiones, de a 500 claves |
| `/carga/partidos/{codigo}/audiencia` | POST | InfluxDB | Usuarios conectados por region (tabla `audiencia`, solo las 12 regiones del Hito 8) |

Las rutas por lotes existen porque un pico de gol son cientos de comentarios por segundo en la
misma particion (el Hito 6 proyecto 300/s). En la notebook del grupo un lote de 1.000 tarda
~330 ms: ~3.000 comentarios/s (6.000 inserts/s contando las dos tablas). No se usa `BATCH` de
Cassandra: avisa a los 5 KB y rechaza a los 50 KB, y no es mas rapido que escribir en paralelo.

## Formato de error (unico para toda la API)

```json
{
  "error": {
    "tipo": "no_encontrado",
    "mensaje": "No existe un equipo con codigo 'ZZZ'.",
    "request_id": "3f1a9c3e-...-...-...-..."
  }
}
```

| `tipo` | HTTP | Ejemplo real |
|---|---|---|
| `no_autorizado` | 401 | Ruta `/carga` sin header `X-Token-Carga` o con un token distinto de `API_TOKEN_CARGA`. |
| `validacion` | 400 | `desde` no es ISO 8601; `bloque_horario` no tiene el formato `AAAAMMDDHHmm`; `confederacion` fuera de la lista. |
| `no_encontrado` | 404 | Codigo de equipo/partido/jugador inexistente; sesion ausente o expirada; cache miss. |
| `conflicto` | 409 | `PATCH /partidos/{codigo}/estado` con una transicion que `Partido.CambiarEstado` rechaza. |
| `dependencia_no_disponible` | 503 | La base correspondiente no responde (contenedor caido, red). |
| `timeout_dependencia` | 504 | La base no respondio dentro del timeout (Hito 11). |
| `carga_deshabilitada` | 503 | Ruta `/carga` en una API sin `API_TOKEN_CARGA` configurado. |
| `error_interno` | 500 | Cualquier excepcion no prevista. El mensaje nunca incluye la excepcion original. |

## Idempotencia (RF19, RNF14)

| Operacion | Comportamiento ante reintento |
|---|---|
| Todos los `GET` | Sin efectos, cualquier cantidad de reintentos es segura. |
| `POST /partidos/{codigo}/comentarios` | Requiere `clave_idempotencia` del cliente. El `comentario_id` se deriva de `(partido, bloque, clave)`: repetir la misma request sobreescribe la misma fila, no crea una nueva. |
| `DELETE /partidos/{codigo}/cache` | Invalidar algo ya invalidado devuelve `habia_valor: false`, no un error. |
| `PATCH /partidos/{codigo}/estado` | Pedir el estado que el partido ya tiene devuelve `sin_cambios: true` con 200, no un 409. |
| `PUT /carga/...` (Neo4j, Redis) | `MERGE` / `SET` por clave: repetir la misma carga deja el mismo dato. |
| `POST /carga/partidos/{codigo}/estadisticas` | Mismo punto (medicion + tags + timestamp) = se pisa, no se duplica. |
| `DELETE /carga/...` | Borrar algo que ya no esta devuelve 200 (`borrado: false` / `habia_valor: false`). |
| `PUT /carga/partidos/{codigo}/entidad-compleja` | **No** es idempotente: si el objeto ya existe da 409 (IRIS no pisa un partido que puede estar en juego). |

## Por que 200 nunca significa "la dependencia funciono, seguro"

La API nunca traduce una falla de conexion a una lista vacia o a un `null`
silencioso. Una lista vacia real (por ejemplo, "este bloque todavia no tiene
comentarios") es un `200` legitimo; una Cassandra caida es siempre un `503`
con `tipo: dependencia_no_disponible`, nunca lo mismo. La diferencia se
prueba en `tests/integration/` apagando el contenedor correspondiente.
