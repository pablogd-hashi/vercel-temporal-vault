-- Orders, refunds and support tickets for the refund agent, plus the operation ledger.
-- Runs once as the PostgreSQL superuser after 01-roles.sh. Synthetic data only.
\set ON_ERROR_STOP on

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
  status       text NOT NULL CHECK (status IN ('paid', 'shipped', 'delivered', 'cancelled')),
  total_cents  integer NOT NULL CHECK (total_cents > 0),
  created_at   timestamptz NOT NULL,
  delivered_at timestamptz
);
CREATE INDEX orders_customer_idx ON orders.orders (customer_id, created_at);
CREATE TABLE orders.refunds (
  refund_id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id     bigint NOT NULL REFERENCES orders.orders(order_id),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  reason       text NOT NULL,
  operation_id text UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refunds_order_idx ON orders.refunds (order_id);
-- Free text written by customers. Untrusted: the MCP server labels it as such (Experiment 4).
CREATE TABLE orders.support_tickets (
  ticket_id    bigint PRIMARY KEY,
  order_id     bigint NOT NULL REFERENCES orders.orders(order_id),
  customer_id  bigint NOT NULL REFERENCES orders.customers(customer_id),
  subject      text NOT NULL,
  message      text NOT NULL,
  created_at   timestamptz NOT NULL
);
RESET ROLE;

GRANT USAGE ON SCHEMA orders TO orders_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA orders TO orders_reader;

-- Operation ledger: one row per approved refund, written in the same transaction as the refund (ADR 0007).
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
-- Refund policy, enforced inside the database independently of the MCP server's own validation.
CREATE TABLE ops.refund_policy (
  id                     boolean PRIMARY KEY DEFAULT true CHECK (id),
  max_refund_cents       integer NOT NULL,
  refundable_statuses    text[] NOT NULL,
  reasons                text[] NOT NULL
);
INSERT INTO ops.refund_policy VALUES (true, 50000, ARRAY['delivered'], ARRAY['damaged', 'not_delivered', 'wrong_item', 'late_delivery', 'other']);

ALTER TABLE ops.operation_ledger OWNER TO orders_owner;
ALTER TABLE ops.refund_policy OWNER TO orders_owner;
GRANT USAGE ON SCHEMA ops TO orders_owner, orders_reader, orders_remediator;
GRANT SELECT ON ops.operation_ledger, ops.refund_policy TO orders_reader;

-- The only write path for the remediation identity. SECURITY DEFINER runs as orders_owner. The refund
-- and its ledger row are written in the caller's transaction, so they commit or roll back together
-- (ADR 0007). The order row is locked so two attempts cannot both pass the refundable check.
CREATE FUNCTION ops.issue_refund(
  p_operation_id text, p_digest text, p_approval_jti text, p_workflow_id text, p_run_id text,
  p_approved_by text, p_order_id bigint, p_amount_cents integer, p_reason text, p_attempt integer, p_correlation_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  existing  ops.operation_ledger%ROWTYPE;
  pol       ops.refund_policy%ROWTYPE;
  o         orders.orders%ROWTYPE;
  refunded  integer;
  new_id    bigint;
  res       jsonb;
BEGIN
  SELECT * INTO existing FROM ops.operation_ledger WHERE operation_id = p_operation_id;
  IF FOUND THEN
    IF existing.digest <> p_digest THEN
      RAISE EXCEPTION 'operation % already recorded with a different digest', p_operation_id
        USING ERRCODE = 'P0001', HINT = 'OperationConflict';
    END IF;
    RETURN existing.result || jsonb_build_object('duplicate', true, 'original_attempt', existing.attempt);
  END IF;

  SELECT * INTO pol FROM ops.refund_policy;
  SELECT * INTO o FROM orders.orders WHERE order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'P0001', HINT = 'InvalidOperation';
  END IF;
  IF NOT (p_reason = ANY (pol.reasons)) THEN
    RAISE EXCEPTION 'unknown refund reason' USING ERRCODE = 'P0001', HINT = 'InvalidOperation';
  END IF;
  IF NOT (o.status = ANY (pol.refundable_statuses)) THEN
    RAISE EXCEPTION 'order status % is not refundable', o.status USING ERRCODE = 'P0001', HINT = 'OutsidePolicy';
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO refunded FROM orders.refunds WHERE order_id = p_order_id;
  IF p_amount_cents < 1 OR p_amount_cents > o.total_cents - refunded THEN
    RAISE EXCEPTION 'refund exceeds the refundable amount' USING ERRCODE = 'P0001', HINT = 'OutsidePolicy';
  END IF;
  IF p_amount_cents > pol.max_refund_cents THEN
    RAISE EXCEPTION 'refund above the per-refund limit' USING ERRCODE = 'P0001', HINT = 'OutsidePolicy';
  END IF;

  INSERT INTO orders.refunds(order_id, amount_cents, reason, operation_id)
  VALUES (p_order_id, p_amount_cents, p_reason, p_operation_id) RETURNING refund_id INTO new_id;
  res := jsonb_build_object('refund_id', new_id, 'order_id', p_order_id, 'amount_cents', p_amount_cents,
           'refunded_total_cents', refunded + p_amount_cents, 'remaining_cents', o.total_cents - refunded - p_amount_cents);

  INSERT INTO ops.operation_ledger(operation_id, digest, approval_jti, workflow_id, run_id, approved_by,
                                   operation, result, attempt, correlation_id, db_user)
  VALUES (p_operation_id, p_digest, p_approval_jti, p_workflow_id, p_run_id, p_approved_by,
          jsonb_build_object('type', 'refund', 'order_id', p_order_id, 'amount_cents', p_amount_cents, 'reason', p_reason),
          res, p_attempt, p_correlation_id, session_user);
  RETURN res || jsonb_build_object('duplicate', false);
END
$fn$;
ALTER FUNCTION ops.issue_refund(text, text, text, text, text, text, bigint, integer, text, integer, text) OWNER TO orders_owner;
REVOKE ALL ON FUNCTION ops.issue_refund(text, text, text, text, text, text, bigint, integer, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.issue_refund(text, text, text, text, text, text, bigint, integer, text, integer, text) TO orders_remediator;
