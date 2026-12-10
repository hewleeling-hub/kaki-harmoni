import { whatsappLink, businessConfig } from "@/config/business";
import { CHRISTMAS, christmasOnSale, voucherBuyHref } from "@/config/promotions";
import Link from "next/link";
import { Lotti } from "@/components/ui/Lotti";

/**
 * The band announcing the Christmas Special Voucher.
 *
 * Renders nothing outside its sale window, so it can sit in the page
 * unconditionally and stop existing on its own after 31 December. The date check
 * runs on the server on every request (the homepage is dynamic).
 *
 * The voucher is sold by WhatsApp, as on the poster: the button opens a chat
 * with the request already written.
 */
export function ChristmasBanner({ now = new Date() }: { now?: Date }) {
  if (!christmasOnSale(now)) return null;
  const c = CHRISTMAS;
  const usual = c.usualPrice ?? "";
  return (
    <section
      aria-labelledby="christmas-title"
      className="relative overflow-hidden rounded-[22px] border border-[#b8323a]/25 bg-[linear-gradient(150deg,#FFF6EA_0%,#F8E7D4_100%)] p-6 shadow-[var(--shadow-warm)] sm:p-8"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <span className="rounded-full bg-[#b8323a] px-4 py-1.5 text-[15px] font-bold uppercase tracking-wide text-white sm:text-[16px]">
          Until {c.sellUntilLabel}
        </span>
        <p className="text-[18px] font-medium leading-snug text-brown sm:text-[20px]">
          A little Christmas treat for your feet.
        </p>
      </div>

      <div className="mt-4 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2
          id="christmas-title"
          className="text-[26px] leading-tight text-olive-dark sm:text-[30px]"
          style={{ fontFamily: "var(--font-heading)" }}
        >
          {c.title}
        </h2>
        <span className="text-[20px] leading-tight text-olive-dark/80 sm:text-[22px]">{c.titleZh}</span>
      </div>

      <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span
          className="text-[40px] font-bold leading-none text-[#b8323a] sm:text-[48px]"
          style={{ fontFamily: "var(--font-heading)" }}
        >
          {c.price}
        </span>
        <span className="text-[18px] text-brown/70 line-through sm:text-[20px]">{usual}</span>
        <span className="text-[16px] text-brown sm:text-[18px]">usual price 通常价 {c.usualPrice}</span>
      </div>

      <p className="mt-3 text-[17px] leading-relaxed text-brown">
        1 foot soak session · 1次足部水疗浸泡体验
      </p>

      <div className="mt-5 flex flex-col divide-y divide-[#b8323a]/20 rounded-[18px] border border-[#b8323a]/20 bg-ivory/70 sm:flex-row sm:divide-x sm:divide-y-0">
        <div className="flex-1 px-2 py-2 text-center sm:px-4">
          <p className="text-[14px] font-semibold uppercase tracking-wide text-brown/80">Buy by</p>
          <p className="mt-1 text-[17px] font-bold leading-snug text-[#b8323a] sm:text-[18px]">{c.sellUntilLabel}</p>
        </div>
        <div className="flex-1 px-2 py-2 text-center sm:px-4">
          <p className="text-[14px] font-semibold uppercase tracking-wide text-brown/80">Valid until</p>
          <p className="mt-1 text-[17px] font-bold leading-snug text-[#b8323a] sm:text-[18px]">{c.redeemByLabel}</p>
          <p className="mt-0.5 text-[14px] text-muted">有效期至 2027年5月31日</p>
        </div>
      </div>

      {/* id="voucher-form": the anchor the pricing ladder's "get a voucher" button
          has always pointed at, so it lands here while this offer is on. */}
      <div id="voucher-form" className="mt-5 scroll-mt-28">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Link
            href={voucherBuyHref(c)}
            className="inline-flex min-h-13 w-full items-center justify-center rounded-[26px] bg-[#b8323a] px-7 text-[17px] font-semibold text-white transition hover:brightness-110 sm:w-auto sm:text-[18px]"
          >
            Buy online · {c.price} →
          </Link>
          <a
            href={whatsappLink(c.whatsappMessage)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-13 w-full items-center justify-center rounded-[26px] bg-[#25D366] px-7 text-[17px] font-semibold text-[#073b1d] transition hover:brightness-105 sm:w-auto sm:text-[18px]"
          >
            Or WhatsApp {businessConfig.whatsappDisplay}
          </a>
        </div>
        <p className="mt-2.5 text-[15px] leading-relaxed text-brown">
          Buy online in a minute — pay now and pick your time later, or book a time now. Up to {c.maxPerPerson} per
          person. 欢迎 WhatsApp 咨询
        </p>
      </div>

      <div className="pointer-events-none absolute -bottom-2 right-3 hidden opacity-95 sm:block" aria-hidden>
        <Lotti size={96} />
      </div>
    </section>
  );
}
