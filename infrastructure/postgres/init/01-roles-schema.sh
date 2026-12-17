#!/bin/sh
# Runs once, as the PostgreSQL superuser, when the ordersdb volume is first created.
# Creates the protected sandbox schema, group roles used by Vault dynamic roles, and the
# operation ledger. Synthetic data only. Never point this lab at a real database.
set -eu
: "${VAULT_ADMIN_PASSWORD:?VAULT_ADMIN_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v vault_pw="$VAULT_ADMIN_PASSWORD" <<'SQL'
-- Group roles (NOLOGIN). Vault-created users become members of these.
CREATE ROLE orders_owner NOLOGIN;   -- owns orders tables; membership allows CREATE INDEX
CREATE ROLE orders_reader NOLOGIN;  -- read-only inspection
CREATE ROLE orders_remediator NOLOGIN; -- may call the allow-listed remediation function only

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

CREATE SCHEMA orders AUTHORIZATION orders_owner;
CREATE SCHEMA ops;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

SET ROLE orders_owner;
CREATE TABLE orders.customers (
  customer_id  bigint PRIMARY KEY,
  name         text NOT NULL,
  region       text NOT NULL,
  created_at   timestamptz NOT NULL
);
CREATE TABLE orders.orders (
  order_id     bigint PRIMARY KEY,
  customer_id  bigint NOT NULL REFERENCES orders.customers(customer_id),
  status       text NOT NULL,
  total_cents  integer NOT NULL,
  created_at   timestamptz NOT NULL
);
RESET ROLE;

GRANT USAGE ON SCHEMA orders TO orders_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA orders TO orders_reader;

-- Operation ledger: one row per approved remediation, written in the same
-- transaction as the mutation (ADR 0007).
CREATE TABLE ops.operation_ledger (
  operation_id   text PRIMARY KEY,
  digest         text NOT NULL,
  approval_jti   text NOT NULL UNIQUE,
  workflow_id    text NOT NULL,
  run_id         text NOT NULL,
  approved_by    text NOT NULL,
  operation      jsonb NOT NULL,
  result         jsonb,
  attempt        integer NOT NULL,
  correlation_id text,
  db_user        text NOT NULL DEFAULT current_user,
  committed_at   timestamptz NOT NULL DEFAULT now()
);
-- Which indexes the remediation path may ever create. Enforced inside the database,
-- independently of the MCP server's own validation.
CREATE TABLE ops.remediation_allowlist (
  table_name  text NOT NULL,
  column_name text NOT NULL,
  PRIMARY KEY (table_name, column_name)
);
INSERT INTO ops.remediation_allowlist VALUES
  ('orders', 'customer_id'), ('orders', 'created_at'), ('orders', 'status'),
  ('customers', 'region');

ALTER TABLE ops.operation_ledger OWNER TO orders_owner;
ALTER TABLE ops.remediation_allowlist OWNER TO orders_owner;
GRANT USAGE ON SCHEMA ops TO orders_owner, orders_reader, orders_remediator;
GRANT SELECT ON ops.operation_ledger, ops.remediation_allowlist TO orders_reader;

-- The only write path for the remediation identity. SECURITY DEFINER runs as orders_owner
-- (the table owner, required for CREATE INDEX). The ledger row and the index are created in
-- the caller's transaction, so they commit or roll back together (ADR 0007).
-- Plain CREATE INDEX, not CONCURRENTLY: CONCURRENTLY cannot run inside a transaction block.
CREATE FUNCTION ops.apply_create_index(
  p_operation_id text, p_digest text, p_approval_jti text, p_workflow_id text, p_run_id text,
  p_approved_by text, p_table text, p_columns text[], p_attempt integer, p_correlation_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  existing ops.operation_ledger%ROWTYPE;
  idx_name text;
  stmt     text;
  t0       timestamptz;
  res      jsonb;
BEGIN
  SELECT * INTO existing FROM ops.operation_ledger WHERE operation_id = p_operation_id;
  IF FOUND THEN
    IF existing.digest <> p_digest THEN
      RAISE EXCEPTION 'operation % already recorded with a different digest', p_operation_id
        USING ERRCODE = 'P0001', HINT = 'OperationConflict';
    END IF;
    RETURN existing.result || jsonb_build_object('duplicate', true, 'original_attempt', existing.attempt);
  END IF;

  IF p_columns IS NULL OR cardinality(p_columns) NOT BETWEEN 1 AND 3
     OR cardinality(p_columns) <> (SELECT count(DISTINCT c) FROM unnest(p_columns) c) THEN
    RAISE EXCEPTION 'invalid column list' USING ERRCODE = 'P0001', HINT = 'InvalidOperation';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_columns) c
             WHERE NOT EXISTS (SELECT 1 FROM ops.remediation_allowlist a
                               WHERE a.table_name = p_table AND a.column_name = c)) THEN
    RAISE EXCEPTION 'operation not in remediation allow-list' USING ERRCODE = 'P0001', HINT = 'NotAllowListed';
  END IF;

  idx_name := 'dal_' || p_table || '_' || substr(p_operation_id, 1, 12);
  stmt := format('CREATE INDEX %I ON orders.%I (%s)', idx_name, p_table,
                 (SELECT string_agg(format('%I', c), ', ') FROM unnest(p_columns) c));
  t0 := clock_timestamp();
  EXECUTE stmt;
  res := jsonb_build_object('index_name', idx_name, 'statement', stmt,
           'build_ms', round(extract(epoch FROM clock_timestamp() - t0) * 1000));

  INSERT INTO ops.operation_ledger(operation_id, digest, approval_jti, workflow_id, run_id, approved_by,
                                   operation, result, attempt, correlation_id, db_user)
  VALUES (p_operation_id, p_digest, p_approval_jti, p_workflow_id, p_run_id, p_approved_by,
          jsonb_build_object('type', 'create_index', 'table', p_table, 'columns', to_jsonb(p_columns)),
          res, p_attempt, p_correlation_id, session_user);
  RETURN res || jsonb_build_object('duplicate', false);
END
$fn$;
ALTER FUNCTION ops.apply_create_index(text, text, text, text, text, text, text, text[], integer, text) OWNER TO orders_owner;
REVOKE ALL ON FUNCTION ops.apply_create_index(text, text, text, text, text, text, text, text[], integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.apply_create_index(text, text, text, text, text, text, text, text[], integer, text) TO orders_remediator;
SQL
