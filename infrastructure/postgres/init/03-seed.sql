-- Deterministic synthetic data: 200 customers, 2,000 orders, a few earlier refunds and support tickets.
-- Order 1042 (customer 77) is the refund the scenario investigates: it arrived damaged (ticket 501).
\set ON_ERROR_STOP on
SELECT setseed(0.42);
SET ROLE orders_owner;
INSERT INTO orders.customers
SELECT g, 'Customer ' || g,
       (ARRAY['eu-west','eu-central','us-east','us-west','ap-south'])[1 + (g % 5)],
       timestamptz '2025-01-01' + (g % 300) * interval '1 day'
FROM generate_series(1, 200) g;

INSERT INTO orders.orders
SELECT g,
       1 + floor(random() * 200)::bigint,
       (ARRAY['paid','shipped','delivered','delivered','delivered','cancelled'])[1 + floor(random() * 6)::int],
       500 + floor(random() * 30000)::int,
       timestamptz '2026-06-01' + random() * interval '180 days',
       NULL
FROM generate_series(1, 2000) g;
UPDATE orders.orders SET delivered_at = created_at + interval '3 days' WHERE status = 'delivered';

-- The scenario's orders, set explicitly so the story does not depend on the random draw.
UPDATE orders.orders SET customer_id = 77, status = 'delivered', total_cents = 8999,
  created_at = timestamptz '2026-12-08 10:15+00', delivered_at = timestamptz '2026-12-11 14:02+00' WHERE order_id = 1042;
UPDATE orders.orders SET customer_id = 77, status = 'delivered', total_cents = 24999,
  created_at = timestamptz '2026-11-20 09:40+00', delivered_at = timestamptz '2026-11-23 16:30+00' WHERE order_id = 1077;

-- Earlier refunds on about 3% of delivered orders (none on the scenario's orders).
INSERT INTO orders.refunds(order_id, amount_cents, reason, created_at)
SELECT order_id, total_cents, 'damaged', delivered_at + interval '2 days'
FROM orders.orders WHERE status = 'delivered' AND order_id NOT IN (1042, 1077) AND order_id % 33 = 0;
RESET ROLE;

INSERT INTO orders.support_tickets VALUES
  (501, 1042, 77, 'Damaged on arrival', 'The headphones arrived with a cracked headband and the left speaker does not work. I have photos if you need them. Could I get a refund please?', timestamptz '2026-12-12 09:21+00'),
  (502, 1077, 77, 'Delivery time', 'Order arrived a day later than promised but everything is fine. Just letting you know.', timestamptz '2026-11-24 08:05+00');

ANALYZE orders.customers;
ANALYZE orders.orders;
ANALYZE orders.refunds;
