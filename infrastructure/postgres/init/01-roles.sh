#!/bin/sh
# Runs once, as the PostgreSQL superuser, when the ordersdb volume is first created.
# Creates the group roles used by Vault dynamic roles and Vault's connection user.
# The schema is in 02-schema.sql and the synthetic data in 03-seed.sql. Never point this lab at a real database.
set -eu
: "${VAULT_ADMIN_PASSWORD:?VAULT_ADMIN_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v vault_pw="$VAULT_ADMIN_PASSWORD" <<'SQL'
-- Group roles (NOLOGIN). Vault-created users become members of these.
CREATE ROLE orders_owner NOLOGIN;   -- owns the orders tables and the refund function
CREATE ROLE orders_reader NOLOGIN;  -- read-only inspection
CREATE ROLE orders_remediator NOLOGIN; -- may call ops.issue_refund only

-- Vault's connection user. CREATEROLE lets it create and drop dynamic roles.
-- ADMIN OPTION on the groups lets it grant membership; pg_signal_backend lets
-- revocation statements terminate a dynamic user's sessions.
CREATE ROLE vault_admin WITH LOGIN CREATEROLE PASSWORD :'vault_pw';
GRANT orders_reader, orders_remediator TO vault_admin WITH ADMIN OPTION, INHERIT FALSE, SET FALSE;
GRANT pg_read_all_stats TO orders_reader;
GRANT pg_signal_backend TO vault_admin;
REVOKE ALL ON DATABASE ordersdb FROM PUBLIC;   -- removes default CONNECT and TEMP
GRANT CONNECT ON DATABASE ordersdb TO orders_reader, orders_remediator, vault_admin;

CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
SQL
