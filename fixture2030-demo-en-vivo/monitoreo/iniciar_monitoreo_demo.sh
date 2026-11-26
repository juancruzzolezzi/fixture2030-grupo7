#!/usr/bin/env bash
# Levanta el monitoreo del Hito 13 (Prometheus, Grafana y exporters) con el override de la
# demo: Grafana en 127.0.0.1:${GRAFANA_PUERTO_DEMO:-3001} y con paneles embebibles.
# Es lo mismo que fixture2030-hito-13-monitoreo/scripts/iniciar_monitoreo.sh, mas el override.
# Necesita las bases del Hito 10 levantadas y la API en el puerto 8000.
set -euo pipefail
DEMO="$(cd "$(dirname "$0")" && pwd)"
H13="$DEMO/../../fixture2030-hito-13-monitoreo"
ENV_H10="$DEMO/../../fixture2030-hito-10-api-integrada/.env"
PUERTO="${GRAFANA_PUERTO_DEMO:-3001}"
cd "$H13"
[ -f "$ENV_H10" ] || { echo "ERROR: falta $ENV_H10 (ver el README del Hito 10)"; exit 1; }
[ -f .env ] || { echo "ERROR: falta $H13/.env: cp .env.example .env y poner una password"; exit 1; }
if grep -q "=CAMBIAR_" .env; then echo "ERROR: cambiar GRAFANA_PASSWORD en $H13/.env"; exit 1; fi
docker compose --env-file "$ENV_H10" --env-file .env -f docker-compose.yml -f "$DEMO/grafana-demo.yml" up -d
echo "Esperando a Prometheus y Grafana..."
for _ in $(seq 1 30); do
  if curl -fs -m 3 http://127.0.0.1:9090/-/healthy >/dev/null && curl -fs -m 3 "http://127.0.0.1:$PUERTO/api/health" >/dev/null; then
    echo "Prometheus: http://localhost:9090/targets"
    echo "Grafana:    http://localhost:$PUERTO/d/fixture2030"
    echo "Demo:       python servidor.py --grafana http://127.0.0.1:$PUERTO   (3001 es el valor por defecto)"
    exit 0
  fi
  sleep 2
done
echo "ERROR: no respondieron en 60 s. Revisar: docker compose logs prometheus grafana (en el Hito 13)"; exit 1
