import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/auth";
import { logActivity, logAudit } from "@/lib/activity";
import { findOrCreateCustomer, phoneKeyFor, recordMarketingConsent } from "@/lib/customer";
import { voucherAllowance, refuseVoucherClaim } from "@/lib/vouchers";
import { allVoucherOffers, currentOrLatestVoucherOffer, offerOnSaleAt, PREPAID_SOAK } from "@/config/promotions";
import { packageExpiry } from "@/lib/packages";

// GET /api/vouchers — every voucher with its owner and booked slot (staff only).
//
// Service-role client because `vouchers` has RLS on and no policies: the
// browser can never read it, so the staff check below is the only gate.
export async function GET() {
  const staff = await requireStaff();
  if (!staff) {
    return NextResponse.json({ error: "Staff only." }, { status: 401 });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("vouchers")
    .select(
      "id, created_at, phone_normalised, price_myr, status, expires_on, paid_at, redeemed_at, voucher_no, notes, purchase_id, signups(name, phone), purchases(booking_date, booking_time)",
    )
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: "Could not load vouchers." }, { status: 500 });
  }

  return NextResponse.json({ vouchers: data ?? [] });
}

// How the guest paid at the counter. DuitNow is stored as 'ewallet', the same
// word the online checkout writes, so one payment method means one thing in the
// dashboard whichever way the sale arrived.
const METHODS: Record<string, string> = { cash: "cash", duitnow: "ewallet", card: "card" };

// POST /api/vouchers — record a voucher sold over the counter (staff only).
//
// A walk-in buys and pays on the spot, so this writes everything the online
// route would have written once the money arrived: the customer, a confirmed
// purchase, its line item, and one voucher row per voucher — already paid, with
// no slot, which is exactly what makes it redeemable later. Written the same way
// so the per-person cap, the redeem-by date and the staff list all treat it like
// an online sale. It goes through the SAME cap and sale-window rules; a counter
// sale is not a way round the two-per-person limit printed on the poster.
export async function POST(request: NextRequest) {
  const staff = await requireStaff();
  if (!staff) {
    return NextResponse.json({ error: "Staff only." }, { status: 401 });
  }

  let body: {
    name?: string;
    phone?: string;
    quantity?: number;
    payment_method?: string;
    marketing_consent?: boolean;
    sold_on?: string;
    after_close?: boolean;
    sale_type?: string;
    offer_id?: string;
    /** Discount in RM taken off EACH voucher, so it can be matched to the till (StoreHub). */
    discount_myr?: number;
    /** The number(s) printed on the voucher(s), separated by commas or spaces — one per voucher. */
    voucher_nos?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const name = body.name?.trim().slice(0, 120);
  const phone = body.phone?.trim().slice(0, 40);
  const quantity = Number(body.quantity ?? 1);
  const method = METHODS[body.payment_method ?? "cash"];
  const discount = Math.round(Number(body.discount_myr ?? 0) * 100) / 100;

  if (!name) return NextResponse.json({ error: "Enter the customer's name." }, { status: 400 });
  if (!phone || !phoneKeyFor(phone)) {
    return NextResponse.json({ error: "Enter a phone number so the voucher can be found again." }, { status: 400 });
  }
  if (!method) return NextResponse.json({ error: "Choose how they paid." }, { status: 400 });
  if (!Number.isFinite(discount) || discount < 0) {
    return NextResponse.json({ error: "Enter the discount as an amount in RM, or leave it at 0." }, { status: 400 });
  }

  /* TWO KINDS OF SALE.
       "promo"  — a special-offer voucher (11.11 or Christmas), under THAT offer's
                  own window, per-person limit and redeem-by date.
       "normal" — a regular prepaid soak at the standard price: no promotion, no
                  window, no limit, valid six months from the day it was paid.
     The staff form picks between them; the server decides everything else. */
  const isNormal = body.sale_type === "normal";
  const offer = isNormal
    ? null
    : (allVoucherOffers().find((o) => o.id === body.offer_id) ?? currentOrLatestVoucherOffer());
  const productId = isNormal ? PREPAID_SOAK.productId : offer!.productId;
  const offerId = isNormal ? PREPAID_SOAK.id : offer!.id;
  const maxQuantity = isNormal ? PREPAID_SOAK.maxPerOrder : offer!.maxPerPerson;

  /* WHEN they paid, not when it is being written down. Staff often record a
     payment a day or more after it arrived, and an offer ends at a fixed moment:
     judging by "today" would refuse somebody who paid inside the window just
     because the entry was made after it. So the sale date is a field, defaulting
     to today, and a promo's window is checked against THAT. It cannot be in the
     future. */
  const todayKL = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
  const soldOn = body.sold_on?.trim() || todayKL;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(soldOn) || Number.isNaN(Date.parse(`${soldOn}T00:00:00Z`)) || soldOn > todayKL) {
    return NextResponse.json({ error: "Choose the date they paid — it can't be in the future." }, { status: 400 });
  }
  const backdated = soldOn < todayKL;
  // Midday Kuala Lumpur on that day: unambiguously inside it, whatever the time zone.
  const saleMoment = backdated ? new Date(`${soldOn}T12:00:00+08:00`) : new Date();
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) {
    return NextResponse.json({ error: `Choose 1 to ${maxQuantity} vouchers.` }, { status: 400 });
  }

  const admin = createAdminClient();

  /* Voucher numbers, when given: exactly one per voucher, none repeated, none
     already in use. Checked before anything is written. */
  const numbers = (body.voucher_nos ?? "")
    .split(/[\s,;]+/)
    .map((n) => n.trim().slice(0, 40))
    .filter(Boolean);
  if (numbers.length > 0) {
    if (numbers.length !== quantity) {
      return NextResponse.json(
        { error: `You entered ${numbers.length} voucher number${numbers.length === 1 ? "" : "s"} for ${quantity} voucher${quantity === 1 ? "" : "s"}. Enter one per voucher, or leave it blank and add them later with Edit.` },
        { status: 400 },
      );
    }
    const lower = numbers.map((n) => n.toLowerCase());
    if (new Set(lower).size !== lower.length) {
      return NextResponse.json({ error: "The same voucher number is entered twice." }, { status: 400 });
    }
    // The table is small, so compare case-insensitively here rather than build a pattern query.
    const { data: used } = await admin.from("vouchers").select("voucher_no").not("voucher_no", "is", null);
    const taken = (used ?? []).find((r) => lower.includes(String(r.voucher_no).trim().toLowerCase()));
    if (taken) {
      return NextResponse.json({ error: `Voucher number ${taken.voucher_no} is already recorded on another voucher.` }, { status: 409 });
    }
  }

  /* The owner's one-off override for a promo: honour the offer price for a sale
     made AFTER it closed (staff tick it for that sale only). The limit still
     applies, and a date before the offer opened is still refused. */
  let honouredLate = false;
  if (offer) {
    const regularlyOnSale = offerOnSaleAt(offer, saleMoment);
    honouredLate = !regularlyOnSale && body.after_close === true && saleMoment >= offer.sellFrom;

    // The cap and the sale window, before anything is written — a refused sale
    // must not leave a customer row behind.
    const refusal = refuseVoucherClaim({
      offer,
      allowance: await voucherAllowance(admin, phone, offer),
      wanted: quantity,
      onSale: regularlyOnSale || honouredLate,
    });
    if (refusal) {
      // The commonest cause after an offer ends: the entry is dated today.
      const hint =
        refusal.reason === "sale_closed" && !backdated
          ? ` If they paid on or before ${offer.sellUntilLabel}, set the date they paid to that day.`
          : "";
      return NextResponse.json({ error: refusal.message + hint, reason: refusal.reason }, { status: 409 });
    }
  }

  // The price is the catalogue's, never the request's — less any discount staff entered.
  const { data: product } = await admin
    .from("products")
    .select("id, name, price_myr")
    .eq("id", productId)
    .maybeSingle();
  if (!product) {
    return NextResponse.json({ error: "Could not find that voucher in the catalogue." }, { status: 500 });
  }
  const listPrice = Number(product.price_myr);
  // The discount is RM off each voucher. It can't exceed the price: a negative
  // line is meaningless, and a free voucher should be recorded as one on purpose.
  if (discount > listPrice) {
    return NextResponse.json({ error: `The discount can't be more than the voucher's price (RM${listPrice.toFixed(2)}).` }, { status: 400 });
  }
  const unit = Math.round((listPrice - discount) * 100) / 100;
  const total = Math.round(unit * quantity * 100) / 100;
  const label = discount > 0 ? `${product.name} (RM${discount.toFixed(2)} off)` : product.name;
  const expiresOn = isNormal ? packageExpiry(soldOn) : offer!.redeemByISO;

  const found = await findOrCreateCustomer(admin, { name, phone, source: "Walk-in" });
  if (!found) {
    return NextResponse.json({ error: "Could not add that customer. Please try again." }, { status: 500 });
  }
  const { customer } = found;

  // Only when the customer said yes; never switches consent off. Best-effort —
  // see recordMarketingConsent: the sale must not be lost over it.
  if (body.marketing_consent === true) {
    await recordMarketingConsent(admin, customer.id, "walk_in_sale");
  }

  const actor = staff.email ?? "staff";
  // paid_at is when the money arrived; for a payment recorded later that is the
  // day it was made. The rows are dated the same, so reports and the cap's
  // history show the sale on the day it happened.
  const now = saleMoment.toISOString();
  const dated = backdated ? { created_at: now } : {};

  const { data: purchase, error: purchaseError } = await admin
    .from("purchases")
    .insert({
      signup_id: customer.id,
      product_name: quantity > 1 ? `${quantity}× ${label}` : label,
      amount_myr: total,
      payment_method: method,
      status: "confirmed",
      ...dated,
    })
    .select("id")
    .single();
  if (purchaseError || !purchase) {
    return NextResponse.json({ error: "Could not record the sale. Nothing was saved." }, { status: 500 });
  }

  // Like the online route, a missing line item does not undo the sale: the
  // header already carries the total.
  const { error: itemError } = await admin.from("order_items").insert({
    purchase_id: purchase.id,
    product_id: product.id,
    product_name: label,
    quantity,
    unit_price_myr: unit,
    line_total_myr: total,
  });
  if (itemError) console.error("walk-in order_items insert failed:", itemError.message);

  const notes =
    (backdated
      ? `Walk-in sale recorded by ${actor} on ${todayKL}; paid ${soldOn}.`
      : `Walk-in sale recorded by ${actor}.`) +
    (discount > 0 ? ` RM${discount.toFixed(2)} discount per voucher.` : "") +
    (honouredLate && offer ? ` Offer honoured after it closed (${offer.sellUntilLabel}).` : "");

  // ONE ROW PER VOUCHER, unattached: the cap counts rows, and no slot means
  // nothing is booked against them yet.
  const { data: vouchers, error: voucherError } = await admin
    .from("vouchers")
    .insert(
      Array.from({ length: quantity }, (_, i) => ({
        voucher_no: numbers[i] ?? null,
        signup_id: customer.id,
        phone_normalised: phoneKeyFor(phone),
        offer_id: offerId,
        product_id: product.id,
        price_myr: unit,
        status: "paid",
        paid_at: now,
        expires_on: expiresOn,
        purchase_id: null,
        notes,
        ...dated,
      })),
    )
    .select("id");

  if (voucherError || !vouchers?.length) {
    // The money would be on a purchase with no voucher to show for it. Take the
    // purchase back out so nothing half-recorded is left to puzzle over.
    console.error("walk-in voucher insert failed:", voucherError?.message);
    await admin.from("order_items").delete().eq("purchase_id", purchase.id);
    await admin.from("purchases").delete().eq("id", purchase.id);
    return NextResponse.json({ error: "Could not record the vouchers. Nothing was saved." }, { status: 500 });
  }

  const supabase = await createClient();
  if (found.created) {
    await logActivity(supabase, {
      entity_type: "signup",
      entity_id: customer.id,
      action: "signup_created",
      actor,
      metadata: { source: "walk_in_voucher" },
    });
  }
  await logActivity(supabase, {
    entity_type: "purchase",
    entity_id: purchase.id,
    action: "walk_in_voucher_sold",
    actor,
    metadata: {
      quantity,
      payment_method: method,
      sale_type: isNormal ? "normal" : "promo",
      offer_id: offerId,
      ...(discount > 0 ? { discount_myr: discount } : {}),
      ...(honouredLate ? { honoured_after_close: true } : {}),
      ...(backdated ? { paid_on: soldOn, recorded_on: todayKL } : {}),
    },
  });
  await logAudit(supabase, {
    table_name: "purchases",
    row_id: purchase.id,
    operation: "INSERT",
    new_data: { signup_id: customer.id, amount_myr: total, status: "confirmed", payment_method: method },
    actor,
  });

  return NextResponse.json(
    {
      ok: true,
      purchase_id: purchase.id,
      quantity,
      total,
      expires_on: expiresOn,
      customer: { name: customer.name, customer_no: customer.customer_no, created: found.created },
    },
    { status: 201 },
  );
}
