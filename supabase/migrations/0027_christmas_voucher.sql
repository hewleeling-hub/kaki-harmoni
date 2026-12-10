-- Christmas Special Voucher — RM20 a session.
--
-- APPLIED to production on 28 November 2026 (a few days before the sale), on request.
--
-- INSERTED INACTIVE ON PURPOSE. The site selling it (config/promotions.ts,
-- isLiveVoucherProduct) treats the voucher on sale right now as sellable even with
-- active = false, and anything that lists "active" products (the previous release,
-- the catalogue admin's on/off switch) leaves it alone. So it can be added ahead of
-- the release without appearing anywhere it should not, and there is no flag to flip
-- when the sale opens or to flip back when it closes.
--
-- A catalogue product like any other, so its price comes from the database at
-- checkout. Sale window: to 31 December 2026; redeem by 31 May 2027.
insert into products (id, name, description, price_myr, category, active, sort_order)
values (
  'c0000000-0000-0000-0000-000000000011',
  'Christmas Special Voucher',
  'One 15-minute foot soak. Bought by 31 December 2026, redeemable until 31 May 2027.',
  20.00,
  'service',
  false,
  0
)
on conflict (id) do nothing;
