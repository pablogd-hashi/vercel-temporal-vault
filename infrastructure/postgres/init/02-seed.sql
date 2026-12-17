-- Deterministic synthetic data. ~100k customers, ~2M orders.
-- The missing index on orders(customer_id, created_at) is the reproducible performance problem.
SELECT setseed(0.42);
SET ROLE orders_owner;
INSERT INTO orders.customers
SELECT g,
       'Customer ' || g,
       (ARRAY['eu-west','eu-central','us-east','us-west','ap-south'])[1 + (g % 5)],
       timestamptz '2024-01-01' + (g % 700) * interval '1 day'
FROM generate_series(1, 100000) g;

INSERT INTO orders.orders
SELECT g,
       1 + floor(random() * 100000)::bigint,
       (ARRAY['pending','paid','shipped','delivered','cancelled'])[1 + floor(random() * 5)::int],
       500 + floor(random() * 50000)::int,
       timestamptz '2024-01-01' + random() * interval '700 days'
FROM generate_series(1, 2000000) g;
RESET ROLE;

COMMENT ON TABLE orders.orders IS 'Customer orders. Synthetic data for the durable agent lab.';
ANALYZE orders.customers;
ANALYZE orders.orders;
