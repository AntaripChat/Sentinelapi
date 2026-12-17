#!/bin/sh
# Runs once, when the database volume is empty. Creates the three roles and the database.
# sentinel_owner   runs migrations and owns the tables
# sentinel_app     used by the application; row-level security always applies
# sentinel_system  cross-tenant maintenance; bypasses row-level security
set -eu

: "${SENTINEL_OWNER_PASSWORD:?}" "${SENTINEL_APP_PASSWORD:?}" "${SENTINEL_SYSTEM_PASSWORD:?}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$SENTINEL_OWNER_PASSWORD" \
  -v app_pw="$SENTINEL_APP_PASSWORD" \
  -v system_pw="$SENTINEL_SYSTEM_PASSWORD" <<'SQL'
CREATE ROLE sentinel_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE sentinel_app LOGIN PASSWORD :'app_pw';
CREATE ROLE sentinel_system LOGIN PASSWORD :'system_pw' BYPASSRLS;
CREATE DATABASE sentinelapi OWNER sentinel_owner;
REVOKE ALL ON DATABASE sentinelapi FROM PUBLIC;
GRANT CONNECT ON DATABASE sentinelapi TO sentinel_app, sentinel_system;
SQL

# "prisma migrate dev" needs a scratch database. Local development only.
if [ "${SENTINEL_OWNER_CREATEDB:-false}" = "true" ]; then
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
    -c 'ALTER ROLE sentinel_owner CREATEDB'
fi
