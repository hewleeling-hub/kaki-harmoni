import { whatsappLink, businessConfig } from "@/config/business";
import { CHRISTMAS, christmasOnSale } from "@/config/promotions";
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
        <span className="text-[18px] text-brown/70 line-through sm:text-[20px]">{c.usualPrice}</span>
        <span className="text-[16px] text-brown sm:text-[18px]">usual price 通常价 {c.usualPrice}</span>
      </div>

      <p className="mt-3 text-[17px] leading-relaxed text-brown">
        {c.buys} · {c.buysZh}
      </p>

      <div className="mt-5 flex flex-col divide-y divide-[#b8323a]/20 rounded-[18px] border border-[#b8323a]/20 bg-ivory/70 sm:flex-row sm:divide-x sm:divide-y-0">
        <div className="flex-1 px-2 py-2 text-center sm:px-4">
          <p className="text-[14px] font-semibold uppercase tracking-wide text-brown/80">Buy by</p>
          <p className="mt-1 text-[17px] font-bold leading-snug text-[#b8323a] sm:text-[18px]">{c.sellUntilLabel}</p>
        </div>
        <div className="flex-1 px-2 py-2 text-center sm:px-4">
          <p className="text-[14px] font-semibold uppercase tracking-wide text-brown/80">Valid until</p>
          <p className="mt-1 text-[17px] font-bold leading-snug text-[#b8323a] sm:text-[18px]">{c.validUntilLabel}</p>
          <p className="mt-0.5 text-[14px] text-muted">有效期至 2027年5月31日</p>
        </div>
      </div>

      <div className="mt-5">
        <a
          href={whatsappLink(c.whatsappMessage)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-13 w-full items-center justify-center rounded-[26px] bg-[#25D366] px-7 text-[17px] font-semibold text-[#073b1d] transition hover:brightness-105 sm:w-auto sm:text-[18px]"
        >
          WhatsApp to get yours · {businessConfig.whatsappDisplay}
        </a>
        <p className="mt-2.5 text-[15px] leading-relaxed text-brown">
          Message us on WhatsApp to buy · 欢迎 WhatsApp 咨询
        </p>
      </div>

      <div className="pointer-events-none absolute -bottom-2 right-3 hidden opacity-95 sm:block" aria-hidden>
        <Lotti size={96} />
      </div>
    </section>
  );
}
