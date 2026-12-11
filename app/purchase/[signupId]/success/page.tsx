import Link from "next/link";
import Logo from "@/app/logo";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatSlotTime } from "@/lib/slots";
import { PRELAUNCH_MODE, PAYMENT_QR, LAUNCH_WINDOW } from "@/lib/config";
import { whatsAppLink, BUSINESS_WHATSAPP_NUMBER } from "@/lib/whatsapp";
import { voucherOfferForProduct } from "@/config/promotions";

const money = (n: number) => `RM${Number(n).toFixed(2)}`;

export default async function PurchaseSuccessPage({ params }: { params: Promise<{ signupId: string }> }) {
  const { signupId } = await params;
  const supabase = createAdminClient();

  // The newest booking, not "the" booking: a returning guest has several, and
  // .maybeSingle() throws outright as soon as there is more than one row.
  const { data: purchase } = await supabase
    .from("purchases")
    .select("*")
    .eq("signup_id", signupId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: signup } = await supabase
    .from("signups")
    .select("name")
    .eq("id", signupId)
    .maybeSingle();

  /* Does this order contain the 11.11 voucher? Read from the order lines, which
     carry the product id, rather than guessed from the name. The redeem-by date
     comes from the offer in config/promotions.ts like every other surface. */
  const { data: items } = purchase
    ? await supabase.from("order_items").select("product_id").eq("purchase_id", purchase.id)
    : { data: null };
  // The offer the order was bought under, so the terms printed are that offer's own.
  const voucherOffer = (items ?? []).map((i) => voucherOfferForProduct(i.product_id)).find(Boolean) ?? null;
  const hasVoucher = !!voucherOffer;

  const hasBooking = !!purchase?.booking_date && !!purchase?.booking_time;
  const isPending = purchase?.status === "pending_payment";
  const isPrepay = purchase?.payment_method === "ewallet";
  const amount = Number(purchase?.amount_myr ?? 0);

  // Lets a customer tell us they've paid, with name + amount pre-filled, so we
  // can match it against the DuitNow transfer and mark the reservation paid.
  const paidWa = whatsAppLink(
    BUSINESS_WHATSAPP_NUMBER,
    `Hi Kaki Harmoni! I've just paid ${money(amount)} for my launch reservation via DuitNow. My name is ${signup?.name ?? ""}.`,
  );

  /* Pay-at-the-door bookings leave no payment message for staff to match, so
     nothing tells the shop to record them. This is the customer's nudge: it
     carries everything needed to write the booking down without looking it up. */
  const refCode = purchase ? String(purchase.id).slice(0, 8).toUpperCase() : "";
  const doorWa = whatsAppLink(
    BUSINESS_WHATSAPP_NUMBER,
    [
      hasVoucher
        ? `Hi Kaki Harmoni! I've just ordered ${purchase?.product_name ?? "a voucher"} and will pay ${money(amount)} at the door.`
        : `Hi Kaki Harmoni! I've just booked ${purchase?.product_name ?? "a visit"} and will pay ${money(amount)} at the door.`,
      hasBooking ? `Slot: ${purchase?.booking_date} at ${formatSlotTime(purchase?.booking_time)}.` : "",
      hasVoucher
        ? `Payment by ${voucherOffer?.sellUntilLabel} for the ${voucherOffer?.price} price; voucher must be redeemed by ${voucherOffer?.redeemByLabel}.`
        : "",
      `Name: ${signup?.name ?? ""}. Booking ref: ${refCode}.`,
    ]
      .filter(Boolean)
      .join(" "),
  );

  /* What the customer sends when they message to book a time. It has to match
     where the money is: someone paying at the door has NOT bought anything yet,
     and "I've bought my voucher" would tell staff the opposite of the truth. */
  const voucherBookMessage = (() => {
    const what = purchase?.product_name ?? voucherOffer?.title ?? "Christmas Special Voucher";
    const who = `Name: ${signup?.name ?? ""}. Ref: ${refCode}.`;
    if (isPending && !isPrepay) {
      return `Hi Kaki Harmoni! I've ordered ${what} (${money(amount)}) and will pay at the door by ${voucherOffer?.sellUntilLabel} for the ${voucherOffer?.price} price. I'd like to book a time. ${who}`;
    }
    if (isPending && isPrepay) {
      return `Hi Kaki Harmoni! I've ordered ${what} and paid ${money(amount)} by DuitNow. I'd like to book a time. ${who}`;
    }
    return `Hi Kaki Harmoni! I've bought ${what} and would like to book a time. ${who}`;
  })();

  /* A voucher is a purchase, not a reservation, and until the money is in it is
     not confirmed — a prepay is waiting on the transfer, a door payment on the
     customer turning up. Saying "confirmed" on this screen told people they were
     done when the payment step was still ahead of them. */
  const voucherHeading = voucherOffer?.bookLaterByDefault
    ? !isPending
      ? "Purchase confirmed!"
      : isPrepay
        ? "Scan to pay to complete your purchase"
        : "Purchase received — pay at the door"
    : null;

  const heading = voucherHeading
    ? voucherHeading
    : hasBooking
    ? "You're all booked!"
    : PRELAUNCH_MODE
    ? "You're on the launch list!"
    : "Reservation confirmed!";

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white/80 rounded-2xl shadow-sm border border-black/5 p-8 text-center space-y-4">
        <Logo size="sm" />
        <div className="mx-auto h-12 w-12 rounded-full flex items-center justify-center text-white text-xl" style={{ background: "var(--clay)" }}>
          ✓
        </div>
        <h1 className="font-display text-2xl font-semibold" style={{ color: "var(--lagoon-dark)" }}>
          {heading}
        </h1>

        {hasBooking ? (
          <div className="rounded-lg bg-black/5 px-4 py-3 text-left">
            <p className="text-xs uppercase tracking-wide text-black/40 mb-1">Your visit</p>
            <p className="font-display text-lg font-semibold" style={{ color: "var(--lagoon-dark)" }}>
              {new Date(purchase.booking_date + "T00:00:00").toLocaleDateString(undefined, {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
            </p>
            <p className="text-black/70">{formatSlotTime(purchase.booking_time)}</p>
          </div>
        ) : PRELAUNCH_MODE ? (
          <p className="text-black/70">
            We open in {LAUNCH_WINDOW} — we&apos;ll message you then to pick your time.
            Your launch price is locked in.
          </p>
        ) : (
          /* Paid, no date — the "pick my time later" path. This has to say what
             happens next, or a customer who has just handed over money is left
             on a screen that thanks them and tells them nothing. */
          voucherOffer?.bookLaterByDefault ? (
            <div className="space-y-3">
              <p className="text-black/70">
                {isPending
                  ? isPrepay
                    ? "Once you've paid, message us on WhatsApp to let us know and to book your time — any time before "
                    : "Message us on WhatsApp to let us know about your order and to book your time — any time before "
                  : "Thanks! To book your time, message us on WhatsApp — whenever you're ready, any time before "}
                {voucherOffer.redeemByLabel}.
              </p>
              <a
                href={whatsAppLink(BUSINESS_WHATSAPP_NUMBER, voucherBookMessage)}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-semibold text-white"
                style={{ background: "#25D366" }}
              >
                {isPending ? "WhatsApp to notify us and book your time" : "WhatsApp us to book your time"}
              </a>
            </div>
          ) : (
          <p className="text-black/70">
            Thanks! We&apos;ll message you on WhatsApp to arrange a time that suits you. Nothing
            else to do for now.
          </p>
          )
        )}

        {/* Payment, stated plainly. A prepay that staff have not yet verified is
            NOT called "paid" — the money genuinely hasn't been confirmed, and
            saying otherwise on a receipt-shaped screen would be a lie. */}
        {purchase && (
          <div className="rounded-lg bg-black/5 px-4 py-3 text-left space-y-1.5">
            {signup?.name && (
              <p className="text-sm text-black/70">
                <span className="text-black/45">Name:</span> {signup.name}
              </p>
            )}
            {/* Now that more than one thing can be bought, the receipt has to
                say which. */}
            {purchase.product_name && (
              <p className="text-sm text-black/70">
                <span className="text-black/45">{voucherOffer?.bookLaterByDefault ? "Purchase:" : "Booked:"}</span> {purchase.product_name}
              </p>
            )}
            <p className="text-sm text-black/70">
              <span className="text-black/45">Payment:</span>{" "}
              <span className="font-medium" style={{ color: "var(--lagoon-dark)" }}>
                {money(amount)} —{" "}
                {!isPrepay
                  ? "pay at the door"
                  : isPending
                    ? "prepay online (we'll confirm once received)"
                    : "paid"}
              </span>
            </p>
            {hasVoucher && (
              <p className="text-sm text-black/70">
                <span className="text-black/45">Redeem by:</span> {voucherOffer?.redeemByLabel}
              </p>
            )}
            <p className="text-sm text-black/70">
              <span className="text-black/45">Where:</span> Desa Cindaimas Condominium Clubhouse,
              Jalan Sekutu, Taman Gembira, 58200 Kuala Lumpur
            </p>
            <p className="text-xs text-black/45 pt-0.5">
              Booking reference: {String(purchase.id).slice(0, 8).toUpperCase()}
            </p>
          </div>
        )}

        {isPending && isPrepay && (
          <div className="rounded-lg px-4 py-4 space-y-3" style={{ background: "rgba(46,125,123,0.08)" }}>
            <p className="text-sm font-medium" style={{ color: "var(--lagoon-dark)" }}>
              Scan to pay {money(amount)} · DuitNow
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={PAYMENT_QR}
              alt={`DuitNow QR to pay ${money(amount)} to Kaki Harmoni`}
              className="mx-auto w-56 rounded-lg bg-white"
            />
            <p className="text-xs text-black/55">
              Open any bank or e-wallet app, scan, and pay {money(amount)}.{" "}
              {voucherOffer?.bookLaterByDefault
                ? "Your voucher is confirmed once we receive it."
                : "Your spot is locked once we receive it — fully refundable until your slot is confirmed."}
            </p>
            {hasVoucher && (
              <p className="text-xs font-medium text-black/70">
                Pay by {voucherOffer?.sellUntilLabel} for the {voucherOffer?.price} price to be valid. Your{" "}
                {voucherOffer?.shortName} can only be redeemed until {voucherOffer?.redeemByLabel}.
              </p>
            )}
            {!voucherOffer?.bookLaterByDefault && (
              <>
            <a
              href={paidWa}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-semibold text-white"
              style={{ background: "#25D366" }}
            >
              I&apos;ve paid — tell us
            </a>
            <p className="text-xs text-black/45">
              Tap after paying and we&apos;ll confirm your spot within the day.
            </p>
              </>
            )}
          </div>
        )}

        {isPending && !isPrepay && (
          <div className="space-y-3">
            <p className="text-sm text-black/60">
              Payment due at the door — {money(amount)}. See you soon!
            </p>
            {hasVoucher && (
              <p className="text-sm font-semibold" style={{ color: "#8a4a30" }}>
                Payment must be made by {voucherOffer?.sellUntilLabel} for the {voucherOffer?.price}{" "}
                voucher price to be valid. Your {voucherOffer?.shortName} must be redeemed by{" "}
                {voucherOffer?.redeemByLabel}.
              </p>
            )}
            {!voucherOffer?.bookLaterByDefault && (
              <>
            <a
              href={doorWa}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-semibold text-white"
              style={{ background: "#25D366" }}
            >
              {voucherOffer?.bookLaterByDefault ? "WhatsApp to notify us" : "WhatsApp us to confirm"}
            </a>
            <p className="text-xs text-black/45">
              {voucherOffer?.bookLaterByDefault
                ? "Tap to notify us of your purchase so we can note it down."
                : "Tap to send us your booking details so we can note it down."}
            </p>
              </>
            )}
          </div>
        )}

        <Link href="/" className="inline-block rounded-lg px-4 py-2.5 font-medium text-white" style={{ background: "var(--clay)" }}>
          Back to home
        </Link>
      </div>
    </main>
  );
}
