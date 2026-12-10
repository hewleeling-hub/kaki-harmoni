"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { whatsAppLink, BUSINESS_WHATSAPP_NUMBER } from "@/lib/whatsapp";
import { PRELAUNCH_MODE, FIRST_VISIT_PRICE_MYR } from "@/lib/config";
import { withOption, PACKAGES_ARE_DOOR_ONLY } from "@/config/catalogue";
import { isVoucherProduct, voucherOfferForProduct } from "@/config/promotions";

type Product = {
  id: string;
  name: string;
  description: string | null;
  price_myr: number;
  category: string;
};

type PayTiming = "prepay" | "door";

const money = (n: number) => `RM${n.toFixed(2)}`;

/** Services and packages are the thing being bought; add-ons ride along. */
const isMainItem = (p: Product) => p.category === "service" || p.category === "package";

export default function PurchaseForm({
  signupId,
  signupName,
  products,
  slotDate = null,
  slotTime = null,
  preselectedProductId = null,
  option = null,
  isReturning = false,
  voucherAlreadyPaid = false,
  voucherMaxQuantity = 1,
  bookLater = false,
}: {
  signupId: string;
  signupName: string;
  signupPhone: string;
  products: Product[];
  /** Chosen on the previous step; saved with the purchase that confirms it. */
  slotDate?: string | null;
  slotTime?: string | null;
  /** Catalogue row matching the tier clicked on /prices, already validated. */
  preselectedProductId?: string | null;
  /** The raw slug, kept so a bounce back to the calendar doesn't lose it. */
  option?: string | null;
  /** This phone has booked before, so the first-visit price isn't on offer. */
  isReturning?: boolean;
  /**
   * They already bought an 11.11 voucher in the band and are here to pick a
   * date. The voucher line is shown at RM0 — the server prices it the same
   * way, from the voucher row it finds, not from anything this form sends.
   */
  voucherAlreadyPaid?: boolean;
  /**
   * How many vouchers this phone may still buy — the server's number, from the
   * same cap it enforces on submit. 1 for everything that is not the voucher.
   */
  voucherMaxQuantity?: number;
  /** No slot was chosen: they are paying now and arranging the time with us. */
  bookLater?: boolean;
}) {
  const router = useRouter();

  // Add-ons are deliberately not sold here — an extra fifteen minutes or a
  // second coffee is a decision made in the chair, and the shop handles it in
  // person. The filter stays so a reactivated add-on row could never sneak
  // into this list as if it were a bookable visit.
  const mainItems = useMemo(() => products.filter(isMainItem), [products]);

  // One visit, one main item. The FAQ is explicit that a Double Reset is two
  // soaks for ONE person and that a pair should "book a soak each", so a
  // quantity stepper here would both contradict the copy and overbook the slot
  // — capacity is counted per booking, not per head.
  const [selectedId, setSelectedId] = useState<string | null>(
    preselectedProductId ?? mainItems[0]?.id ?? null,
  );
  /* Only the voucher is ever more than one — see maxQuantityFor() in
     /api/purchases for why a visit cannot be. */
  const [quantity, setQuantity] = useState(1);
  const [payTiming, setPayTiming] = useState<PayTiming>("prepay");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selected = mainItems.find((p) => p.id === selectedId) ?? null;
  const hasCatalogue = mainItems.length > 0;

  // A package is settled at the shop, never prepaid here — see
  // PACKAGES_ARE_DOOR_ONLY, the one switch governing this and the matching
  // server-side rule, and the reasoning behind it.
  const isPackage = selected?.category === "package";
  const doorOnly = PACKAGES_ARE_DOOR_ONLY && isPackage;
  const effectiveTiming: PayTiming = doorOnly ? "door" : payTiming;

  /* A voucher already paid for in the band costs nothing to book. The server
     decides this too, from the voucher row; the form must agree with it or
     the customer is shown a price they will not be charged. */
  const usingPaidVoucher = voucherAlreadyPaid && isVoucherProduct(selected?.id);

  /* The voucher is the one thing sold in twos: the poster allows two per
     person and they are credits, not appointments. Shown only when the server
     says this number has two left — asking for a second one it would refuse is
     a dead control. */
  const buyingVoucher = !usingPaidVoucher && isVoucherProduct(selected?.id);
  const quantityChoices = buyingVoucher ? Math.max(1, voucherMaxQuantity) : 1;
  const effectiveQuantity = quantityChoices > 1 ? quantity : 1;

  const subtotal = usingPaidVoucher
    ? 0
    : selected
      ? Number(selected.price_myr) * effectiveQuantity
      : 0;

  // No surcharge: paying at the door costs exactly what paying online costs.
  // There used to be a first-visit gap (RM25 prepaid against RM30 at the door);
  // the first visit is now RM30 either way, so the total is just the subtotal.
  const total = Math.round(subtotal * 100) / 100;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (hasCatalogue && !selected) {
      setError("Please choose what you'd like to book.");
      return;
    }

    const items = selected
      ? [{ product_id: selected.id, quantity: effectiveQuantity }]
      : [];

    setSubmitting(true);
    try {
      const res = await fetch("/api/purchases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signup_id: signupId,
          pay_timing: effectiveTiming,
          payment_method: effectiveTiming === "prepay" ? "ewallet" : "cash",
          items,
          slot_date: slotDate,
          slot_time: slotTime,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        // Someone else took the last place while this checkout was open. Send
        // them back to choose again rather than leaving them stuck on a dead
        // payment screen — nothing was charged, and their option comes along.
        if (data.slot_taken) {
          router.push(withOption(`/purchase/${signupId}/book?taken=1`, option));
          return;
        }
        setError(data.error || "Something went wrong. Please try again.");
        setSubmitting(false);
        return;
      }

      // The slot was chosen first and saved with this purchase, so payment is
      // the last step for everyone now.
      router.push(`/purchase/${signupId}/success`);
    } catch {
      setError("Something went wrong. Please try again.");
      setSubmitting(false);
    }
  }

  // Two clear cards rather than a compact list: this is the one real decision
  // on the page. Prepay is visually preferred, but paying at the door is a
  // proper booking too and must not read as a penalty.
  //
  // These cards deliberately do NOT restate the item price — it is already on
  // the card above, and repeating it made the same RM25.00 appear twice in a
  // row as though it were two charges. Only the difference between the two
  // ways of paying belongs here; the total is stated once, at the bottom.
  const timingOption = (value: PayTiming, title: string, extra: number, note: string, recommended?: boolean) => {
    const active = payTiming === value;
    return (
      <button
        type="button"
        onClick={() => setPayTiming(value)}
        aria-pressed={active}
        className="w-full min-h-[76px] text-left rounded-xl border-2 px-4 py-3 transition"
        style={{
          borderColor: active ? "var(--lagoon)" : "rgba(0,0,0,0.12)",
          background: active ? "rgba(46,125,123,0.07)" : "white",
        }}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-semibold">{title}</span>
          {extra > 0 && (
            <span className="font-display text-lg font-bold whitespace-nowrap" style={{ color: "var(--clay)" }}>
              +{money(extra)}
            </span>
          )}
        </div>
        {recommended && (
          <span
            className="mt-1.5 inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full"
            style={{ background: "var(--clay)", color: "white" }}
          >
            Best value
          </span>
        )}
        <p className="mt-1 text-xs text-black/55">{note}</p>
      </button>
    );
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {error && (
        <div className="rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm px-4 py-3">
          {error}
        </div>
      )}

      {/* ── What are you booking? ─────────────────────────────────────── */}
      {/* Say why the RM25 option isn't here. Removing it silently left people
          wondering whether the site was broken or the price had gone up —
          worse than the answer, which is simply that they've had it. Warm, not
          a telling-off: they are a returning customer, which is the point. */}
      {isReturning && (
        <div
          className="rounded-xl border px-4 py-3"
          style={{ borderColor: "rgba(46,125,123,0.35)", background: "rgba(46,125,123,0.07)" }}
        >
          <p className="text-sm font-semibold" style={{ color: "var(--lagoon-dark)" }}>
            Welcome back — you&apos;ve already had your first soak with us.
          </p>
          <p className="mt-1 text-xs text-black/60">
            The RM{FIRST_VISIT_PRICE_MYR} first-visit price is a one-off for new guests, so it isn&apos;t
            shown below. Everything else is open to you as usual.
          </p>
        </div>
      )}

      <fieldset>
        <legend className="block text-sm font-medium mb-1.5">What would you like to book?</legend>
        {hasCatalogue ? (
          <div className="grid gap-2">
            {mainItems.map((p) => {
              const active = selectedId === p.id;
              return (
                <label
                  key={p.id}
                  className="flex cursor-pointer items-start gap-3 rounded-xl border-2 px-4 py-3 transition"
                  style={{
                    borderColor: active ? "var(--lagoon)" : "rgba(0,0,0,0.12)",
                    background: active ? "rgba(46,125,123,0.07)" : "white",
                  }}
                >
                  <input
                    type="radio"
                    name="main-item"
                    value={p.id}
                    checked={active}
                    onChange={() => setSelectedId(p.id)}
                    className="mt-1 h-4 w-4 shrink-0 accent-[var(--lagoon)]"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-semibold text-black/80">{p.name}</span>
                      <span
                        className="font-display text-lg font-bold whitespace-nowrap"
                        style={{ color: "var(--lagoon-dark)" }}
                      >
                        {voucherAlreadyPaid && isVoucherProduct(p.id) ? (
                          <span className="text-[13px] uppercase tracking-wide">Already paid</span>
                        ) : (
                          money(Number(p.price_myr))
                        )}
                      </span>
                    </span>
                    {p.description && (
                      <span className="mt-0.5 block text-xs text-black/50">{p.description}</span>
                    )}
                    {PACKAGES_ARE_DOOR_ONLY && p.category === "package" && (
                      <span className="mt-1 inline-block text-[10px] font-bold uppercase tracking-wider text-black/45">
                        Pay at the shop
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        ) : (
          <div className="w-full rounded-lg border border-black/10 bg-black/5 px-3 py-2.5">
            <p className="text-black/80 text-sm font-medium">First Visit — Foot Soak</p>
          </div>
        )}
        {isPackage && (
          <p className="mt-2 text-xs text-black/55">
            You&apos;re booking the first visit today; the rest are yours to arrange whenever
            suits — just message us or ask at the counter.
          </p>
        )}

        {/* ── How many vouchers ──────────────────────────────────────────
            Two is the poster's limit and the server's, so this picker tops
            out where the cap does. A second voucher does NOT need a second
            slot: it is a soak owed, redeemable any time before it expires,
            which is said plainly below so nobody expects two appointments. */}
        {quantityChoices > 1 && (
          <div className="mt-3 rounded-xl border-2 border-black/10 bg-white px-4 py-3">
            <p className="text-sm font-medium">How many vouchers?</p>
            {quantityChoices <= 4 ? (
              <div className="mt-2 flex gap-2">
                {Array.from({ length: quantityChoices }, (_, i) => i + 1).map((n) => {
                  const active = effectiveQuantity === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setQuantity(n)}
                      aria-pressed={active}
                      className="min-h-11 flex-1 rounded-lg border-2 px-3 text-sm font-semibold transition"
                      style={{
                        borderColor: active ? "var(--lagoon)" : "rgba(0,0,0,0.12)",
                        background: active ? "rgba(46,125,123,0.07)" : "white",
                      }}
                    >
                      {n === 1 ? "1 voucher" : `${n} vouchers`}
                      <span className="mt-0.5 block text-xs font-normal text-black/55">
                        {money(Number(selected?.price_myr ?? 0) * n)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              /* An offer with no per-person limit can run to double figures,
                 which a row of buttons cannot hold. */
              <select
                value={effectiveQuantity}
                onChange={(e) => setQuantity(Number(e.target.value))}
                className="mt-2 w-full rounded-lg border-2 border-black/10 bg-white px-3 py-2.5 text-sm font-semibold"
              >
                {Array.from({ length: quantityChoices }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "1 voucher" : `${n} vouchers`} — {money(Number(selected?.price_myr ?? 0) * n)}
                  </option>
                ))}
              </select>
            )}
            {effectiveQuantity > 1 && (
              <p className="mt-2 text-xs text-black/55">
                {bookLater
                  ? "They are yours to use any time before they expire — we'll arrange the dates with you."
                  : "One of them books the time you picked; the rest are yours to use any time before they expire."}
              </p>
            )}
          </div>
        )}
      </fieldset>

      {/* ── How to pay ────────────────────────────────────────────────── */}
      <div>
        <label className="block text-sm font-medium mb-1.5">How would you like to pay?</label>
        {doorOnly ? (
          /* Not a hidden rule: say plainly why there is no choice here, so the
             missing "prepay" card doesn't look like a broken page. */
          <div className="rounded-xl border-2 px-4 py-3" style={{ borderColor: "var(--lagoon)", background: "rgba(46,125,123,0.07)" }}>
            <span className="text-sm font-semibold">Pay at the shop</span>
            <p className="mt-1 text-xs text-black/55">
              We set packages up in person so your visits are recorded properly and you know
              exactly what you have left. Nothing to pay now — we&apos;ll hold this slot for you.
            </p>
          </div>
        ) : (
          <div className="grid gap-2">
            {/* Neither option is "best value" any more — they cost the same,
                so the only difference is when you'd rather pay. */}
            {timingOption(
              "prepay",
              "Prepay",
              0,
              buyingVoucher ? "Pay now by DuitNow — your voucher is confirmed once we receive it." : "Secures your slot before you arrive.",
            )}
            {timingOption(
              "door",
              "Pay at the door",
              0,
              buyingVoucher
                ? `Pay at the shop — by ${voucherOfferForProduct(selected?.id)?.sellUntilLabel} for the ${voucherOfferForProduct(selected?.id)?.price} price.`
                : "Settle it with us when you arrive.",
            )}
          </div>
        )}
        {effectiveTiming === "prepay" && (
          <p className="text-xs mt-2 rounded-lg px-3 py-2" style={{ background: "rgba(46,125,123,0.08)", color: "var(--lagoon-dark)" }}>
            Your spot is only locked once payment is received — we&apos;ll show you a
            DuitNow QR to scan on the next step. Fully refundable until your slot is confirmed.
          </p>
        )}
        {/* Outside the prepay box on purpose: the deadline holds whichever way
            they pay, and the voucher can be paid for at the door too. */}
        {buyingVoucher && (
          <div className="mt-2 space-y-1.5">
            {/* The deadline for the offer price, said where the choice is made:
                paying at the door is allowed, but only until the sale ends. */}
            {effectiveTiming === "door" && (
              <p className="text-xs font-semibold rounded-lg px-3 py-2" style={{ background: "rgba(201,124,93,0.12)", color: "#8a4a30" }}>
                If you pay at the door, payment must be made by{" "}
                {voucherOfferForProduct(selected?.id)?.sellUntilLabel} for the{" "}
                {voucherOfferForProduct(selected?.id)?.price} price to be valid.
              </p>
            )}
            <p className="text-xs font-semibold rounded-lg px-3 py-2" style={{ background: "rgba(201,124,93,0.12)", color: "#8a4a30" }}>
              Your {voucherOfferForProduct(selected?.id)?.shortName ?? "voucher"} can only be redeemed until{" "}
              {voucherOfferForProduct(selected?.id)?.redeemByLabel}.
            </p>
          </div>
        )}
      </div>


      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-lg px-4 py-2.5 font-medium text-white transition disabled:opacity-60 flex items-center justify-center gap-2"
        style={{ background: "var(--clay)" }}
      >
        {submitting && <span className="h-4 w-4 rounded-full border-2 border-white/40 border-t-white animate-spin" />}
        {submitting
          ? "Confirming…"
          : PRELAUNCH_MODE
          ? `Reserve my spot — ${money(total)}`
          : `Confirm — ${money(total)}`}
      </button>

      <p className="text-center">
        <a
          href={whatsAppLink(
            BUSINESS_WHATSAPP_NUMBER,
            `Hi Kaki Harmoni! This is ${signupName}. I signed up but need a bit more time before reserving — please remind me!`,
          )}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-2 w-full rounded-lg px-4 py-2.5 font-medium text-white"
          style={{ background: "#25D366" }}
        >
          <WhatsAppIcon />
          Remind me on WhatsApp instead
        </a>
      </p>
      <p className="text-center">
        <Link href="/" className="text-sm text-black/45 hover:text-black/65 underline underline-offset-2">
          No thanks, maybe another time
        </Link>
      </p>
    </form>
  );
}

function WhatsAppIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.28-1.38a9.9 9.9 0 0 0 4.76 1.21h.01c5.46 0 9.9-4.45 9.9-9.91C21.96 6.45 17.5 2 12.04 2Zm5.8 14.13c-.24.68-1.4 1.3-1.94 1.38-.5.08-1.11.11-1.79-.11a16.5 16.5 0 0 1-1.65-.62c-2.9-1.25-4.8-4.16-4.94-4.35-.14-.19-1.18-1.57-1.18-3 0-1.42.75-2.12 1.01-2.41.26-.29.58-.36.77-.36.19 0 .39 0 .55.01.18.01.42-.07.65.5.24.58.82 2 .89 2.15.07.15.12.32.02.51-.1.19-.15.31-.29.48-.15.17-.31.37-.44.5-.15.14-.3.3-.13.59.17.29.76 1.26 1.64 2.04 1.13 1.01 2.08 1.32 2.37 1.47.29.15.46.13.63-.08.17-.2.72-.84.92-1.13.19-.29.39-.24.65-.14.27.1 1.68.79 1.97.94.29.14.48.21.55.33.07.12.07.7-.17 1.38Z" />
    </svg>
  );
}
