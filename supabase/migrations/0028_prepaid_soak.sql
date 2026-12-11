-- Prepaid Soak — RM30, one 15-minute foot soak paid for now and used later.
--
-- APPLIED to production on 11 December 2026, on request.
--
-- The "Normal" type on the staff walk-in voucher form: a regular prepaid soak at
-- the standard price, not tied to any promotion, valid 6 months from the day it
-- was paid. INSERTED INACTIVE on purpose — it is only ever recorded by staff in
-- the dashboard, so it must never appear on the customer-facing checkout menu.
-- Vouchers and order lines need a catalogue row to point at (foreign keys), which
-- is all this is for.
insert into products (id, name, description, price_myr, category, active, sort_order)
values (
  'c0000000-0000-0000-0000-000000000012',
  'Prepaid Soak',
  'One 15-minute foot soak, paid for in advance and used later. Valid 6 months from the day paid. Recorded by staff at the counter.',
  30.00,
  'service',
  false,
  0
)
on conflict (id) do nothing;
