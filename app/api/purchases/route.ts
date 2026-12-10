import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { logActivity, logAudit } from "@/lib/activity";
import { scoreLead } from "@/lib/scoring";
import { sendSalesAlert, purchaseConfirmedEmail } from "@/lib/email";
import { remainingFor, isClosedDate, closedMessageFor } from "@/lib/slots";
import { occupancyForDate } from "@/lib/capacity";
import { hasBookedBefore } from "@/lib/customer";
import {
  FIRST_VISIT_PRODUCT_ID,
  PACKAGES_ARE_DOOR_ONLY,
  soaksForProductId,
} from "@/config/catalogue";
import { promotionForBookingDate, isPromotionProduct, isVoucherProduct, activeVoucherOffer, currentOrLatestVoucherOffer, voucherOfferForProduct } from "@/config/promotions";
import { voucherAllowance, refuseVoucherClaim, unusedVoucherFor } from "@/lib/vouchers";
import { phoneKeyFor } from "@/lib/customer";
import { resolveLines, summarise, isMainCategory } from "@/lib/order-lines";

export async function POST(request: NextRequest) {
  let body: {
    signup_id?: string;
    payment_method?: string;
    pay_timing?: string;
    items?: { product_id?: string; quantity?: number }[];
    slot_date?: string;
    slot_time?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const signup_id = body.signup_id;
  const payTiming = body.pay_timing === "door" ? "door" : "prepay";
  const payment_method = body.payment_method?.trim() || "online_transfer";

  if (!signup_id) {
    return NextResponse.json({ error: "Missing signup." }, { status: 400 });
  }

  const supabase = createAdminClient();

  const { data: signup, error: signupError } = await supabase
    .from("signups")
    .select("*")
    .eq("id", signup_id)
    .maybeSingle();

  if (signupError || !signup) {
    return NextResponse.json({ error: "Signup not found." }, { status: 404 });
  }

  // Repeat visits are the whole proposition — the routine ladder only means
  // anything if a guest can come back — so a converted signup is no longer
  // turned away here. The one thing that does NOT repeat is the discounted
  // first visit, enforced once the lines are priced below.
  const isReturning = await hasBookedBefore(supabase, signup);

  // The slot is chosen BEFORE payment, so it arrives with the purchase and is
  // written on the same row. Nothing holds it in between — re-check capacity
  // here, because someone else may have paid for the last place meanwhile.
  const slot_date = body.slot_date?.trim() || null;
  const slot_time = body.slot_time?.trim() || null;

  const lines = await resolveLines(supabase, body.items);

  // Capacity is re-checked AFTER the lines are priced, because how much room a
  // booking needs depends on what it is: a Double Reset is two soaks back to
  // back and holds two machines, so a slot with one place left is full for it.
  // Checking before the lines were known would have waved that through.
  //
  // Nothing reserves the slot between picking it and paying, so this is the
  // real gate — someone else may have taken the last machine meanwhile.
  if (slot_date && slot_time) {
    /* A closed day offers no slots, but the date travels in the URL and this is
       the only place a hand-made or stale one is stopped. */
    if (isClosedDate(slot_date)) {
      return NextResponse.json({ error: closedMessageFor(slot_date), closed: true }, { status: 409 });
    }
    const occupancy = await occupancyForDate(supabase, slot_date);
    // resolveLines guarantees exactly one main item, so the booking's shape is
    // that line's. Add-ons occupy no machine.
    //
    // QUANTITY IS DELIBERATELY NOT A MULTIPLIER here. Two vouchers are two
    // prepaid soaks, not two soaks at once: one may be booked into this slot
    // and the other is a credit to spend on another day. Multiplying would
    // make a customer buying their two allowed vouchers need two free
    // machines at the same time, and be refused a slot that has room for them.
    const soaks = lines
      .filter((l) => l.category === "service" || l.category === "package")
      .reduce((most, l) => Math.max(most, soaksForProductId(l.product_id)), 1);

    if (remainingFor(occupancy, slot_time, soaks) < 1) {
      return NextResponse.json(
        { error: "That time slot just filled up. Please pick another.", slot_taken: true },
        { status: 409 },
      );
    }
  }

  // The first visit is priced below the standard single as an acquisition
  // offer, so it is available once per person. The checkout doesn't show it to
  // a returning guest; this is what makes that a rule rather than a hint.
  // `product_id === null` catches the legacy fallback line, which IS the RM25
  // first visit under another name. Without that clause a returning guest whose
  // options came back empty would fall through to it and be charged the
  // introductory price again, every visit.
  const isFirstVisitLine = (l: { product_id: string | null }) =>
    l.product_id === FIRST_VISIT_PRODUCT_ID || l.product_id === null;

  // ── Promotion days ────────────────────────────────────────────────────────
  // On Malaysia Day the offer is the only thing bookable, for everyone: the
  // first visit is paused and no package goes through. And the offer is only
  // bookable ON its day. Both directions are checked, because the checkout
  // hides the wrong options but a stale tab, a shared link or a hand-made
  // request would otherwise walk straight past that.
  const bookingPromo = promotionForBookingDate(slot_date);
  const mainLine = lines.find((l) => isMainCategory(l.category));

  if (bookingPromo && mainLine?.product_id !== bookingPromo.productId) {
    return NextResponse.json(
      {
        error: `On ${bookingPromo.dateISO === "2026-09-16" ? "Malaysia Day" : "that day"} we're serving the ${bookingPromo.title} only — ${bookingPromo.price}, soak, any drink and a slice of cake. Please reload and pick it, or choose another date.`,
        promotion_only: true,
      },
      { status: 409 },
    );
  }

  /* The 11.11 voucher is bookable here, under the SAME per-person cap the band
     enforces — counted on the phone number, so two bought in the band and two
     booked here is still two, not four. Checked server-side because the
     checkout only hides the option; a stale tab or a hand-built request would
     otherwise buy a capped price without going through the cap. */
  const bookingVoucher = isVoucherProduct(mainLine?.product_id);
  /* How many vouchers this order buys. resolveLines has already clamped it to
     the offer's own per-person limit, so this is 1 or 2. */
  const voucherQuantity = bookingVoucher ? (mainLine?.quantity ?? 1) : 0;

  /* Two different things wear the same product row.
     ALREADY OWNS ONE: bought in the band, paid for, no slot yet. Booking
     attaches to that voucher and costs nothing more — no cap check, because
     using what you already bought cannot exceed what you were allowed to buy.
     BUYING ONE NOW: no unused voucher, so this is a sale, and the cap applies
     exactly as it does in the band. */
  const heldVoucher = bookingVoucher
    ? await unusedVoucherFor(supabase, signup.phone as string | null)
    : null;

  if (bookingVoucher && !heldVoucher) {
    // The offer THIS product belongs to, not "whichever is on sale": the
    // product the customer picked decides the terms they are buying under.
    const offer = voucherOfferForProduct(mainLine?.product_id) ?? currentOrLatestVoucherOffer();
    const allowance = await voucherAllowance(supabase, signup.phone as string | null, offer);
    const refusal = refuseVoucherClaim({
      offer,
      allowance,
      /* What they are actually buying, not one. Asking for two when one is
         left has to be refused as "you can take 1 more" rather than quietly
         selling two and breaking the cap the poster promises. */
      wanted: voucherQuantity,
      onSale: activeVoucherOffer()?.id === offer.id,
    });
    if (refusal) {
      return NextResponse.json({ error: refusal.message, reason: refusal.reason }, { status: 409 });
    }
  }

  /* Priced to nothing because it is already paid for. Done here, after the
     catalogue priced the line, rather than by trusting anything the browser
     sent: the discount is decided by a voucher row this server found, not by
     a price a request claimed. */
  if (heldVoucher && mainLine) {
    /* Redeeming, not buying. One voucher is one soak, so the quantity collapses
       to 1 however many the request asked for — otherwise a stale tab could
       claim "2" and get two soaks for the price of the one voucher it holds. */
    mainLine.product_name = `${mainLine.product_name} (already paid)`;
    mainLine.quantity = 1;
    mainLine.unit_price_myr = 0;
    mainLine.line_total_myr = 0;
  }

  if (!bookingPromo && isPromotionProduct(mainLine?.product_id)) {
    return NextResponse.json(
      { error: "That offer runs on one day only. Please pick its date, or choose another option." },
      { status: 409 },
    );
  }

  if (isReturning && lines.some(isFirstVisitLine)) {
    return NextResponse.json(
      {
        error:
          "The first-visit price is for your first soak with us. Please pick another option — welcome back!",
        first_visit_used: true,
      },
      { status: 409 },
    );
  }

  // Packages are settled at the shop. Booking one online holds the slot; the
  // money and the package setup happen at the counter, because the app has no
  // visit-credit table and taking RM840 online would record one booking and
  // leave every later visit untracked. Rejected server-side as well as hidden
  // in the form, so a hand-built request can't take the payment either.
  const hasPackage = lines.some((l) => l.category === "package");
  if (PACKAGES_ARE_DOOR_ONLY && hasPackage && payTiming === "prepay") {
    return NextResponse.json(
      {
        error:
          "Packages are set up and paid for at the shop — we'll hold this slot for you, and you can settle it when you arrive.",
      },
      { status: 400 },
    );
  }

  // No surcharge anywhere: a first visit is RM30 online or at the door, and a
  // Single Soak was always RM40 either way. The old prepay/door gap is gone,
  // so the order total is simply what the catalogue says.
  const orderTotal = Math.round(lines.reduce((sum, l) => sum + l.line_total_myr, 0) * 100) / 100;

  // Nothing is actually collected at the moment of checkout — cash is paid in person at the
  // visit, and transfer/e-wallet need staff to verify receipt. Everything starts pending;
  // staff flips it to 'confirmed' via the dashboard once money is actually in hand.
  const paymentStatus = "pending_payment";

  const { data: purchase, error: purchaseError } = await supabase
    .from("purchases")
    .insert({
      signup_id,
      product_name: summarise(lines),
      amount_myr: orderTotal,
      payment_method,
      status: paymentStatus,
      booking_date: slot_date,
      booking_time: slot_time,
    })
    .select()
    .single();

  if (purchaseError || !purchase) {
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }

  /* A voucher booked here has to leave a voucher ROW, or the cap would only
     ever count what the band sold and this route would be an unlimited side
     door into the same price. Same shape the band writes, so one count covers
     both. Failure is logged rather than fatal: the booking and the money are
     already real, and losing the row costs a cap check, not a purchase. */
  /* Attach the voucher they already owned, rather than writing another. This
     is what stops one person counting as two against their own limit, and
     what makes the voucher single-use for booking. */
  const bookedASlot = !!(slot_date && slot_time);

  if (heldVoucher) {
    /* Only when a slot was actually chosen. Someone who already owns a voucher
       and comes through the "I'll pick my time later" path has nothing to
       attach it to — spending it against a dateless purchase would consume the
       soak they paid for and leave them nothing to book with. */
    if (bookedASlot) {
      const { error: attachError } = await supabase
        .from("vouchers")
        .update({ purchase_id: purchase.id })
        .eq("id", heldVoucher.id)
        .is("purchase_id", null); // lost race = somebody already booked it
      if (attachError) {
        console.error("voucher attach failed — it may be bookable twice:", attachError.message);
      }
    }
  } else if (bookingVoucher) {
    const offer = voucherOfferForProduct(mainLine?.product_id) ?? currentOrLatestVoucherOffer();
    const phoneKey = phoneKeyFor(signup.phone as string | null);

    /* ONE ROW PER VOUCHER. The cap counts rows, so two vouchers sold as a
       single RM22 line have to become two rows or the second one is invisible
       to the limit and to the customer, who could then buy two more.

       Only the FIRST is attached to this purchase, and only if a slot was
       chosen: that is the soak being booked right now and it is already spent.
       The rest stay unattached, which is what makes them redeemable later —
       unusedVoucherFor() finds them on the next booking and that soak costs
       nothing more. */
    const rows = Array.from({ length: voucherQuantity }, (_, i) => ({
      signup_id,
      phone_normalised: phoneKey,
      offer_id: offer.id,
      product_id: mainLine?.product_id ?? offer.productId,
      price_myr: mainLine?.unit_price_myr ?? Number(offer.price.replace(/[^0-9.]/g, "")),
      status: "reserved",
      expires_on: offer.redeemByISO,
      purchase_id: i === 0 && bookedASlot ? purchase.id : null,
      notes:
        i === 0 && bookedASlot
          ? `Bought and booked at checkout for ${slot_date}.`
          : "Bought at checkout, awaiting a slot.",
    }));

    const { error: voucherError } = await supabase.from("vouchers").insert(rows);
    if (voucherError) {
      console.error("voucher row insert failed — cap will undercount:", voucherError.message);
    }
  }

  // Persist line items. If the table doesn't exist yet (migration not applied),
  // the order still records its total on the header — don't fail the purchase.
  const { error: itemsError } = await supabase.from("order_items").insert(
    lines.map((l) => ({
      purchase_id: purchase.id,
      product_id: l.product_id,
      product_name: l.product_name,
      quantity: l.quantity,
      unit_price_myr: l.unit_price_myr,
      line_total_myr: l.line_total_myr,
    })),
  );
  if (itemsError) {
    console.error("order_items insert failed (is migration 0006 applied?):", itemsError.message);
  }

  const hoursToPurchase =
    (Date.now() - new Date(signup.created_at).getTime()) / (1000 * 60 * 60);

  const score = scoreLead({
    referralSource: signup.referral_source,
    hasPhone: !!signup.phone,
    hoursToPurchase,
  });

  const { data: updatedSignup, error: updateError } = await supabase
    .from("signups")
    .update({
      status: "converted",
      lead_score: score.lead_score,
      lead_score_source: score.lead_score_source,
      lead_score_confidence: score.lead_score_confidence,
    })
    .eq("id", signup_id)
    .select()
    .single();

  if (updateError || !updatedSignup) {
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }

  await logActivity(supabase, {
    entity_type: "purchase",
    entity_id: purchase.id,
    action: "purchase_confirmed",
    actor: "public_form",
    metadata: { amount_myr: orderTotal, items: lines.length, pay_timing: payTiming, signup_id },
  });
  await logAudit(supabase, {
    table_name: "purchases",
    row_id: purchase.id,
    operation: "INSERT",
    new_data: purchase,
    actor: "public_form",
  });
  await logActivity(supabase, {
    entity_type: "signup",
    entity_id: signup_id,
    action: "lead_scored",
    actor: "score_lead",
    metadata: score.inputs,
  });
  await logAudit(supabase, {
    table_name: "signups",
    row_id: signup_id,
    operation: "UPDATE",
    old_data: signup,
    new_data: updatedSignup,
    actor: "score_lead",
  });

  const alert = purchaseConfirmedEmail({
    name: signup.name,
    email: signup.email,
    amount: orderTotal,
    paymentMethod: payment_method,
  });
  sendSalesAlert(alert.subject, alert.html); // fire-and-forget, never blocks the response

  return NextResponse.json({ purchase, signup: updatedSignup }, { status: 201 });
}
