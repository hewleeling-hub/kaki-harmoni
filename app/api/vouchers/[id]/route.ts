import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/auth";
import { logActivity, logAudit } from "@/lib/activity";
import { voucherOfferForProduct } from "@/config/promotions";

// PATCH /api/vouchers/[id] — mark a voucher paid, undo that, or redeem it
// (staff only).
//
// reserved <-> paid, and paid -> redeemed. Cancelling is left out on purpose: a
// cancelled voucher stops counting against the two-per-person cap, so it
// changes how many a customer may buy and should not be a one-tap button.
// There is no un-redeem either: redemption writes a visit, and taking one back
// would need a record of which row it wrote — the page asks for confirmation
// instead, and a wrong tap is fixed in Supabase.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const staff = await requireStaff();
  if (!staff) {
    return NextResponse.json({ error: "Staff only." }, { status: 401 });
  }

  let body: {
    status?: string;
    redeemed_on?: string;
    edit?: { price_myr?: number; paid_on?: string; expires_on?: string; notes?: string; voucher_no?: string };
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  // Correct a voucher's price, date paid, redeem-by date or note.
  if (body.edit !== undefined) return editVoucher(id, body.edit, staff.email ?? "staff");

  // Correct the date of a voucher that is already redeemed.
  if (body.redeemed_on !== undefined) return changeRedeemedDate(id, body.redeemed_on, staff.email ?? "staff");

  if (body.status === "redeemed") return redeem(id, staff.email ?? "staff");

  if (body.status !== "paid" && body.status !== "reserved") {
    return NextResponse.json({ error: "Status must be paid, reserved or redeemed." }, { status: 400 });
  }

  const markingPaid = body.status === "paid";
  const from = markingPaid ? "reserved" : "paid";

  /* The `.eq("status", from)` makes this a compare-and-set: two staff tapping
     at once, or a stale page, cannot flip a row that has already moved on
     (including to redeemed). Zero rows back means it was not in the state the
     screen thought it was. */
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("vouchers")
    .update({ status: body.status, paid_at: markingPaid ? new Date().toISOString() : null })
    .eq("id", id)
    .eq("status", from)
    .select("id, status, paid_at")
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: "Could not update the voucher." }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json(
      { error: "This voucher has changed since the page loaded. Refresh and try again." },
      { status: 409 },
    );
  }

  const supabase = await createClient();
  const actor = staff.email ?? "staff";
  await logAudit(supabase, {
    table_name: "vouchers",
    row_id: id,
    operation: "UPDATE",
    old_data: { status: from },
    new_data: { status: body.status },
    actor,
  });
  await logActivity(supabase, {
    entity_type: "voucher",
    entity_id: id,
    action: markingPaid ? "voucher_marked_paid" : "voucher_payment_undone",
    actor,
  });

  return NextResponse.json({ voucher: data });
}

/**
 * Redeem a paid voucher and record the visit it pays for.
 *
 * The visit is what puts the soak in the guest's history and the retention
 * numbers; without it a redeemed voucher would be invisible there. It is written
 * the way the online checkout writes a held voucher being booked — a RM0
 * "(already paid)" line — so spend is not counted twice: the RM11 was already
 * counted when the voucher was sold.
 *
 * Two shapes, depending on whether a slot was booked against the voucher:
 *  - purchase_id set: that booking IS the visit, so it is marked attended and
 *    nothing new is written.
 *  - purchase_id null (the walk-in and "pay now, pick later" vouchers): a new
 *    attended RM0 visit dated today.
 *
 * The voucher is claimed first with a compare-and-set, so two taps or two staff
 * cannot each write a visit. If the visit then fails to write, the claim is
 * handed back, so a voucher is never left redeemed with nothing to show for it.
 */
async function redeem(id: string, actor: string) {
  const admin = createAdminClient();

  const { data: v } = await admin
    .from("vouchers")
    .select("id, status, expires_on, signup_id, purchase_id, product_id")
    .eq("id", id)
    .maybeSingle();
  if (!v) return NextResponse.json({ error: "Voucher not found." }, { status: 404 });

  if (v.status === "redeemed") {
    return NextResponse.json({ error: "This voucher has already been redeemed." }, { status: 409 });
  }
  if (v.status !== "paid") {
    return NextResponse.json({ error: "Only a paid voucher can be redeemed — mark it paid first." }, { status: 409 });
  }

  // Kuala Lumpur's today, not the server's: the redeem-by date is a KL date.
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
  if (v.expires_on < today) {
    return NextResponse.json({ error: `This voucher expired on ${v.expires_on} and can no longer be redeemed.` }, { status: 409 });
  }

  const { data: claimed } = await admin
    .from("vouchers")
    .update({ status: "redeemed", redeemed_at: new Date().toISOString(), redeemed_by: actor })
    .eq("id", id)
    .eq("status", "paid")
    .select("id")
    .maybeSingle();
  if (!claimed) {
    return NextResponse.json(
      { error: "This voucher has changed since the page loaded. Refresh and try again." },
      { status: 409 },
    );
  }

  const handBack = async () => {
    await admin
      .from("vouchers")
      .update({ status: "paid", redeemed_at: null, redeemed_by: null })
      .eq("id", id)
      .eq("status", "redeemed");
  };

  let visit: { purchase_id: string; created: boolean } | null = null;

  if (v.purchase_id) {
    const { error } = await admin
      .from("purchases")
      .update({ visit_status: "attended" })
      .eq("id", v.purchase_id);
    if (error) {
      await handBack();
      return NextResponse.json({ error: "Could not record the visit. Nothing was changed." }, { status: 500 });
    }
    visit = { purchase_id: v.purchase_id as string, created: false };
  } else if (v.signup_id) {
    const { data: product } = v.product_id
      ? await admin.from("products").select("name").eq("id", v.product_id).maybeSingle()
      : { data: null };
    const name = `${product?.name ?? voucherOfferForProduct(v.product_id)?.title ?? "Foot Spa Voucher"} (already paid)`;

    const { data: purchase, error } = await admin
      .from("purchases")
      .insert({
        signup_id: v.signup_id,
        product_name: name,
        amount_myr: 0,
        payment_method: "voucher",
        status: "confirmed",
        visit_status: "attended",
        booking_date: today,
      })
      .select("id")
      .single();
    if (error || !purchase) {
      await handBack();
      return NextResponse.json({ error: "Could not record the visit. Nothing was changed." }, { status: 500 });
    }

    const { error: itemError } = await admin.from("order_items").insert({
      purchase_id: purchase.id,
      product_id: v.product_id,
      product_name: name,
      quantity: 1,
      unit_price_myr: 0,
      line_total_myr: 0,
    });
    if (itemError) console.error("redemption order_items insert failed:", itemError.message);

    // A returning visit makes them a converted customer, as Record visit does.
    await admin.from("signups").update({ status: "converted" }).eq("id", v.signup_id).neq("status", "converted");

    visit = { purchase_id: purchase.id as string, created: true };
  }
  // No signup (it was deleted) and no booking: nothing to hang a visit on. The
  // voucher is still redeemed; the response says no visit was written.

  const supabase = await createClient();
  await logActivity(supabase, {
    entity_type: "voucher",
    entity_id: id,
    action: "voucher_redeemed",
    actor,
    metadata: { visit_purchase_id: visit?.purchase_id ?? null, visit_created: visit?.created ?? false },
  });
  await logAudit(supabase, {
    table_name: "vouchers",
    row_id: id,
    operation: "UPDATE",
    old_data: { status: "paid" },
    new_data: { status: "redeemed" },
    actor,
  });

  return NextResponse.json({ voucher: { id, status: "redeemed" }, visit });
}

/**
 * Change the date a voucher was redeemed (it was marked late, or on the wrong day).
 *
 * Moves the voucher's own date and, when redemption wrote a RM0 visit, that
 * visit's date too, so the guest's history and the retention numbers agree with
 * the list. A voucher redeemed against a booked slot keeps the booking as it is:
 * that booking has its own date, which is when they were actually booked in.
 * The visit is found through the activity log entry redemption wrote.
 */
async function changeRedeemedDate(id: string, on: string, actor: string) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(`${on}T00:00:00Z`)) || on > today) {
    return NextResponse.json({ error: "Choose a date that is not in the future." }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: v } = await admin
    .from("vouchers")
    .select("id, status, redeemed_at")
    .eq("id", id)
    .maybeSingle();
  if (!v) return NextResponse.json({ error: "Voucher not found." }, { status: 404 });
  if (v.status !== "redeemed") {
    return NextResponse.json({ error: "Only a redeemed voucher has a redeemed date." }, { status: 409 });
  }

  // Midday Kuala Lumpur, so the date reads the same in any time zone.
  const at = new Date(`${on}T12:00:00+08:00`).toISOString();
  const { data: updated, error } = await admin
    .from("vouchers")
    .update({ redeemed_at: at })
    .eq("id", id)
    .eq("status", "redeemed")
    .select("id")
    .maybeSingle();
  if (error || !updated) {
    return NextResponse.json({ error: "Could not change the date. Refresh and try again." }, { status: 409 });
  }

  const supabase = await createClient();
  const { data: acts } = await supabase
    .from("activities")
    .select("metadata")
    .eq("entity_type", "voucher")
    .eq("entity_id", id)
    .eq("action", "voucher_redeemed")
    .order("created_at", { ascending: false })
    .limit(1);
  const meta = (acts?.[0]?.metadata ?? {}) as { visit_purchase_id?: string | null; visit_created?: boolean };
  let visitMoved = false;
  if (meta.visit_created && meta.visit_purchase_id) {
    const { error: visitError } = await admin
      .from("purchases")
      .update({ booking_date: on, created_at: at })
      .eq("id", meta.visit_purchase_id);
    visitMoved = !visitError;
  }

  await logActivity(supabase, {
    entity_type: "voucher",
    entity_id: id,
    action: "voucher_redeemed_date_changed",
    actor,
    metadata: { from: v.redeemed_at, to: at, visit_moved: visitMoved },
  });
  await logAudit(supabase, {
    table_name: "vouchers",
    row_id: id,
    operation: "UPDATE",
    old_data: { redeemed_at: v.redeemed_at },
    new_data: { redeemed_at: at },
    actor,
  });

  return NextResponse.json({ voucher: { id, redeemed_at: at }, visit_moved: visitMoved });
}

/**
 * Correct the details of a voucher: what was paid for it, the day it was paid,
 * the last day to use it, and its note.
 *
 * The sale is a separate record (a purchase with an order line), and it is what
 * revenue is read from — so a price correction has to reach it too, or the
 * voucher would say RM26.40 while the books still said RM30. The purchase is
 * found by customer, time and product, and is only touched when exactly ONE
 * candidate matches; otherwise the voucher is still corrected and the answer says
 * the sale record could not be matched, so nothing is silently half-edited.
 *
 * Customer name and phone are NOT edited here: the phone is how a person is
 * recognised across every record, so it is changed where the customer is.
 */
async function editVoucher(
  id: string,
  e: { price_myr?: number; paid_on?: string; expires_on?: string; notes?: string; voucher_no?: string },
  actor: string,
) {
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const validDate = (d: string) => DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
  const todayKL = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });

  const admin = createAdminClient();
  const { data: v } = await admin
    .from("vouchers")
    .select("id, status, signup_id, product_id, price_myr, created_at, paid_at, expires_on, notes, voucher_no")
    .eq("id", id)
    .maybeSingle();
  if (!v) return NextResponse.json({ error: "Voucher not found." }, { status: 404 });
  if (v.status === "cancelled") return NextResponse.json({ error: "A cancelled voucher can't be edited." }, { status: 409 });

  const updates: Record<string, unknown> = {};
  const changed: string[] = [];

  let newPrice: number | null = null;
  if (e.price_myr !== undefined) {
    const price = Math.round(Number(e.price_myr) * 100) / 100;
    if (!Number.isFinite(price) || price < 0 || price > 10000) {
      return NextResponse.json({ error: "Enter the price as an amount in RM." }, { status: 400 });
    }
    if (price !== Number(v.price_myr)) {
      newPrice = price;
      updates.price_myr = price;
      changed.push("price");
    }
  }

  let newPaidAt: string | null = null;
  if (e.paid_on !== undefined && e.paid_on !== "") {
    if (v.status === "reserved") {
      return NextResponse.json({ error: "This voucher hasn't been paid yet, so it has no payment date." }, { status: 400 });
    }
    if (!validDate(e.paid_on) || e.paid_on > todayKL) {
      return NextResponse.json({ error: "Choose a payment date that is not in the future." }, { status: 400 });
    }
    const current = v.paid_at ? new Date(v.paid_at as string).toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" }) : null;
    if (e.paid_on !== current) {
      newPaidAt = new Date(`${e.paid_on}T12:00:00+08:00`).toISOString();
      updates.paid_at = newPaidAt;
      changed.push("date paid");
    }
  }

  if (e.expires_on !== undefined && e.expires_on !== "") {
    if (!validDate(e.expires_on)) return NextResponse.json({ error: "That redeem-by date isn't valid." }, { status: 400 });
    if (e.expires_on !== v.expires_on) {
      updates.expires_on = e.expires_on;
      changed.push("redeem-by date");
    }
  }

  /* The number printed on the voucher. Trimmed; empty clears it. It must be unique
     (also enforced by a database index, so two staff saving the same number at
     once cannot both win) — checked here first to give a message that names who
     already has it. */
  if (e.voucher_no !== undefined) {
    const no = e.voucher_no.trim().slice(0, 40) || null;
    if (no !== (v.voucher_no ?? null)) {
      if (no) {
        const { data: clash } = await admin
          .from("vouchers")
          .select("id, signups(name)")
          .ilike("voucher_no", no.replace(/[%_\\]/g, (c) => `\\${c}`))
          .neq("id", id)
          .limit(1)
          .maybeSingle();
        if (clash) {
          const who = (clash.signups as { name?: string } | null)?.name;
          return NextResponse.json(
            { error: `Voucher number ${no} is already recorded${who ? ` against ${who}` : " on another voucher"}.` },
            { status: 409 },
          );
        }
      }
      updates.voucher_no = no;
      changed.push("voucher no.");
    }
  }

  if (e.notes !== undefined) {
    const notes = e.notes.trim().slice(0, 500) || null;
    if (notes !== (v.notes ?? null)) {
      updates.notes = notes;
      changed.push("note");
    }
  }

  if (changed.length === 0) return NextResponse.json({ ok: true, changed: [], sale_updated: null });

  /* A counter sale is dated by the day it was paid everywhere (the voucher row,
     its sale record), so moving the payment date moves the claimed date too. An
     online claim keeps its own claim date. */
  const isWalkIn = (v.notes ?? "").startsWith("Walk-in sale");
  if (newPaidAt && isWalkIn) updates.created_at = newPaidAt;

  // Find the sale record BEFORE changing the voucher's own timestamps.
  let saleId: string | null = null;
  let saleUpdated: boolean | null = null;
  if ((newPrice !== null || (newPaidAt && isWalkIn)) && v.signup_id) {
    const created = new Date(v.created_at as string).getTime();
    const { data: candidates } = await admin
      .from("purchases")
      .select("id, amount_myr, created_at, order_items(id, product_id, quantity, line_total_myr)")
      .eq("signup_id", v.signup_id)
      .eq("status", "confirmed")
      .gte("created_at", new Date(created - 90_000).toISOString())
      .lte("created_at", new Date(created + 90_000).toISOString());
    const matches = (candidates ?? []).filter((p) =>
      (p.order_items as { product_id: string | null }[] | null)?.some((i) => i.product_id === v.product_id),
    );
    if (matches.length === 1) {
      const p = matches[0];
      const line = (p.order_items as { id: string; product_id: string | null; quantity: number; line_total_myr: number | string }[]).find(
        (i) => i.product_id === v.product_id,
      );
      const purchaseUpdates: Record<string, unknown> = {};
      if (newPrice !== null) {
        const delta = Math.round((newPrice - Number(v.price_myr)) * 100) / 100;
        purchaseUpdates.amount_myr = Math.round((Number(p.amount_myr) + delta) * 100) / 100;
        if (line) {
          const lineTotal = Math.round((Number(line.line_total_myr) + delta) * 100) / 100;
          await admin
            .from("order_items")
            .update({ line_total_myr: lineTotal, unit_price_myr: Math.round((lineTotal / line.quantity) * 100) / 100 })
            .eq("id", line.id);
        }
      }
      if (newPaidAt && isWalkIn) purchaseUpdates.created_at = newPaidAt;
      if (Object.keys(purchaseUpdates).length) {
        await admin.from("purchases").update(purchaseUpdates).eq("id", p.id);
      }
      saleId = p.id as string;
      saleUpdated = true;
    } else {
      saleUpdated = false;
    }
  }

  const { error } = await admin.from("vouchers").update(updates).eq("id", id);
  if (error) {
    // 23505 = the unique index caught a duplicate number that slipped past the check above.
    if (error.code === "23505") {
      return NextResponse.json({ error: "That voucher number is already recorded on another voucher." }, { status: 409 });
    }
    return NextResponse.json({ error: "Could not save those changes." }, { status: 500 });
  }

  const supabase = await createClient();
  await logActivity(supabase, {
    entity_type: "voucher",
    entity_id: id,
    action: "voucher_edited",
    actor,
    // What changed, with the money figures (not personal data); the note text stays out of the log.
    metadata: {
      fields: changed,
      ...(newPrice !== null ? { price_from: Number(v.price_myr), price_to: newPrice } : {}),
      sale_record_updated: saleUpdated,
      ...(saleId ? { sale_purchase_id: saleId } : {}),
    },
  });
  await logAudit(supabase, {
    table_name: "vouchers",
    row_id: id,
    operation: "UPDATE",
    old_data: { price_myr: Number(v.price_myr), paid_at: v.paid_at, expires_on: v.expires_on },
    new_data: Object.fromEntries(Object.entries(updates).filter(([k]) => k !== "notes")),
    actor,
  });

  return NextResponse.json({ ok: true, changed, sale_updated: saleUpdated });
}
