-- Christmas Special Voucher — RM20 a session.
--
-- NOT YET APPLIED. Apply it AFTER the code that sells it has deployed, not
-- before: until then the live checkout does not know this id is a voucher and
-- would list it as an ordinary RM20 soak with no per-person limit.
--
-- A catalogue product like any other, so its price comes from the database at
-- checkout. See config/promotions.ts (CHRISTMAS) for the sale window (to 31
-- December 2026) and the redeem-by date (31 May 2027).
--
-- active stays true after the sale closes, like the 11.11 row: vouchers bought
-- now are redeemable until May, so the line has to stay ringable at the counter.
-- The website stops advertising it on its own — that is config/promotions.ts's
-- job, not this row's.
insert into products (id, name, description, price_myr, category, active, sort_order)
values (
  'c0000000-0000-0000-0000-000000000011',
  'Christmas Special Voucher',
  'One 15-minute foot soak. Bought by 31 December 2026, redeemable until 31 May 2027. Maximum 2 per person.',
  20.00,
  'service',
  true,
  0
)
on conflict (id) do update
  set name        = excluded.name,
      description = excluded.description,
      price_myr   = excluded.price_myr,
      category    = excluded.category,
      active      = excluded.active,
      sort_order  = excluded.sort_order;
