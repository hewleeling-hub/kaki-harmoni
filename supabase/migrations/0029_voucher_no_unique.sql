-- A voucher number identifies ONE voucher.
--
-- APPLIED to production on 19 December 2026, on request. Every existing row had
-- no number, so the index could be added with nothing to clean up first.
--
-- The `voucher_no` column has existed since 0023 and held nothing. Staff now
-- record the number printed on the paper/QR voucher against each voucher. A
-- number written twice would make two vouchers indistinguishable at the counter
-- (and let one voucher be redeemed twice), so the database refuses a repeat —
-- ignoring case and surrounding spaces. Rows with no number are unaffected.
create unique index if not exists vouchers_voucher_no_key
  on vouchers (lower(btrim(voucher_no)))
  where voucher_no is not null and btrim(voucher_no) <> '';
