/**
 * One-day and short-run promotions.
 *
 * DATE-DRIVEN, NOT A SWITCH. A one-day offer that needs a person to remember to
 * take it down is still on the site in October, quoting a price the shop no
 * longer honours. These appear and disappear on their own; the only way to be
 * wrong is to get the dates wrong, which is visible here in one place.
 *
 * Times are stored as UTC instants rather than local dates, because the site
 * renders on servers running UTC while the shop lives in Kuala Lumpur (+08:00,
 * no daylight saving). Writing "2026-09-16" and comparing it to a server clock
 * is how a Malaysia Day offer disappears at 8am on the day it runs.
 */

export interface Promotion {
  id: string;
  /**
   * The day it runs, as a booking date (yyyy-mm-dd, Kuala Lumpur).
   *
   * Separate from the instants below on purpose: those decide when the site
   * ADVERTISES the offer, this decides which booking date the offer IS. They
   * answer different questions and conflating them is how an offer stays
   * bookable after it has stopped being advertised.
   */
  dateISO: string;
  /**
   * The catalogue row this offer sells. On its day this is the only thing
   * bookable, so the price a customer pays still comes from the products table
   * like every other line — never from the copy above.
   */
  productId: string;
  /** Short label for the coloured pill. */
  badge: string;
  /** The headline. Kept to the words on the poster. */
  title: string;
  /** The price, as it appears on the poster. */
  price: string;
  /** What the price includes, one item per chip. */
  includes: string[];
  /** The line under the headline — the poster's own words. */
  line: string;
  /** When the offer actually runs, in plain words, for the terms line. */
  whenLabel: string;
  /** Visible from this instant. */
  showsFrom: Date;
  /** Hidden from this instant — the moment the offer stops being true. */
  endsAt: Date;
}

/**
 * Malaysia Day, 16 September 2026. One day only.
 *
 * Ends at 2026-09-16T16:00:00Z, which is midnight at the end of the 16th in
 * Kuala Lumpur. Not 00:00Z on the 16th, which would be 8am local and would pull
 * the offer off the site while the shop was still honouring it.
 */
export const MALAYSIA_DAY: Promotion = {
  id: "malaysia-day-2026",
  dateISO: "2026-09-16",
  productId: "c0000000-0000-0000-0000-000000000009",
  badge: "16 September only",
  title: "Malaysia Day Harmoni",
  price: "RM33",
  // "free" said of one item inside a single price invites the question of what
  // the other two cost. Everything here is the RM33.
  includes: ["Foot relaxation soak", "Any drink", "A slice of cake"],
  line: "A little time for you. A big love for Malaysia.",
  whenLabel: "Wednesday 16 September 2026",
  showsFrom: new Date("2026-09-13T16:00:00Z"), // 14 Sept, midnight in KL
  endsAt: new Date("2026-09-16T16:00:00Z"), // midnight at the end of the 16th, KL
};

const ALL: Promotion[] = [MALAYSIA_DAY];

/**
 * The promotion to show right now, or null.
 *
 * Takes `now` so the behaviour can be tested at a chosen instant rather than
 * only on the day — a one-day offer is otherwise untestable until it is too
 * late to fix.
 */
export function activePromotion(now: Date = new Date()): Promotion | null {
  return ALL.find((p) => now >= p.showsFrom && now < p.endsAt) ?? null;
}

/**
 * The day normal pricing comes back, in words — the day after the offer.
 *
 * Derived rather than written down, so moving the offer's date can't leave the
 * site promising a resumption on a day that no longer follows it. Formatted in
 * UTC because `dateISO` is a calendar date, not an instant: letting the server's
 * zone interpret it would shift the label by a day either side of midnight.
 */
export function resumesLabel(promo: Promotion): string {
  const next = new Date(`${promo.dateISO}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Whether the offer runs today, for copy that says "today" rather than a date. */
export function isRunningToday(promo: Promotion, now: Date = new Date()): boolean {
  const dayStart = new Date(promo.endsAt.getTime() - 24 * 60 * 60 * 1000);
  return now >= dayStart && now < promo.endsAt;
}

/**
 * The offer that OWNS a booking date, or null.
 *
 * On its day nothing else is bookable — not the RM25 first visit, not a
 * package. This is what both the checkout screen and the purchases API ask, so
 * the menu a customer sees and the rule the server enforces cannot drift apart.
 *
 * Deliberately not time-bounded like activePromotion: a date either is Malaysia
 * Day or it isn't, regardless of when someone happens to be looking.
 */
export function promotionForBookingDate(dateISO: string | null | undefined): Promotion | null {
  if (!dateISO) return null;
  return ALL.find((p) => p.dateISO === dateISO) ?? null;
}

/** Is this product one that only exists for a promotion day? */
export function isPromotionProduct(productId: string | null | undefined): boolean {
  return !!productId && ALL.some((p) => p.productId === productId);
}

/* ======================================================================
 * VOUCHER OFFERS
 *
 * A different shape from Promotion above, and deliberately a separate type.
 *
 * A Promotion OWNS a booking date: on its day it is the only thing bookable.
 * A voucher is the opposite — it is bought in one window and redeemed in a
 * much longer one, and it must never stop normal bookings. Expressing 11.11
 * as a Promotion would have made 11 November unbookable for everything else,
 * which is the reverse of what a voucher sale is for.
 *
 * Like Promotion, the windows are UTC instants rather than local dates: the
 * site renders on UTC servers while the shop lives in Kuala Lumpur (+08:00).
 * ====================================================================== */

export interface VoucherOffer {
  id: string;
  /** Catalogue row, so the price charged comes from the database, not copy. */
  productId: string;
  /**
   * The `?option=` slug that carries this offer through the ordinary booking
   * flow, so buying a voucher is the same three steps as buying anything else.
   */
  slug: string;
  badge: string;
  title: string;
  /** The poster is bilingual; the site shows the Chinese line alongside. */
  titleZh?: string;
  /** The price as printed on the poster. */
  price: string;
  /** What that price is per — "per session" on the poster. */
  unit: string;
  /** Exactly what one voucher buys. No more than the poster promises. */
  buys: string;
  /** The purchase cap, enforced at the counter (see the terms note below). */
  maxPerPerson: number;
  /** Sale window. */
  sellFrom: Date;
  sellUntil: Date;
  /**
   * Last day a voucher can be used (yyyy-mm-dd, Kuala Lumpur).
   *
   * Stored onto each voucher row at purchase, so a voucher keeps the terms it
   * was sold under even if a later offer changes them.
   */
  redeemByISO: string;
  /** The same day in words, for the band. */
  redeemByLabel: string;
  /** The last day to buy, in words. */
  sellUntilLabel: string;
  /** Short name for running copy: "11.11 voucher", "Christmas voucher". */
  shortName: string;
  /** The conditions in one line: "buy by 11 Nov, 2 per person, redeem by 31 Dec". */
  termsShort: string;
  /** The price it replaces, struck out beside the offer price (e.g. "RM30"). */
  usualPrice?: string;
  /** Opening line for a WhatsApp enquiry about this offer. */
  whatsappMessage?: string;
  /** True when the offer has its own banner component, so the generic band skips it. */
  customBanner?: boolean;
  /**
   * No per-person total: anyone may buy as many as they like. `maxPerPerson`
   * then means the most in ONE order (a sanity ceiling, not a cap on holdings).
   */
  unlimited?: boolean;
  /**
   * Skip the time picker when buying. The voucher is a prepaid credit, so a
   * customer who arrives for it goes straight to paying and picks a date later.
   */
  bookLaterByDefault?: boolean;
}

/**
 * 11.11 Foot Spa Voucher — RM11 a session, bought by 11 November 2026 and used
 * any time up to 31 December 2026. Maximum two per person.
 *
 * sellUntil is 2026-11-11T16:00:00Z, which is midnight at the end of the 11th
 * in Kuala Lumpur — not 00:00Z on the 11th, which is 8am local and would close
 * the sale while the shop was still taking money for it.
 *
 * NOTE ON THE TWO LIMITS: "maximum 2 per person" and "redeem by 31 December"
 * are promises the WEBSITE makes but only the COUNTER keeps. There is no
 * voucher table, no issued codes and no redemption tracking — staff write the
 * voucher number on the paper intake form as they already do. That was a
 * deliberate scope decision to get the offer live inside its sale window. If
 * the offer is repeated, issuing real codes is the thing to build first.
 */
export const ELEVEN_ELEVEN: VoucherOffer = {
  id: "eleven-eleven-2026",
  productId: "c0000000-0000-0000-0000-000000000010",
  slug: "eleven-eleven",
  badge: "11.11 offer",
  title: "11.11 Foot Spa Voucher",
  titleZh: "足浴优惠券",
  price: "RM11",
  unit: "per session",
  // The poster says "foot spa voucher" and nothing else. It does NOT include a
  // drink, unlike a standard visit, so the copy must not imply one.
  buys: "One 15-minute foot soak.",
  maxPerPerson: 2,
  sellFrom: new Date("2026-10-28T00:00:00Z"),
  sellUntil: new Date("2026-11-11T16:00:00Z"), // midnight ending 11 Nov, KL
  sellUntilLabel: "11 November 2026",
  redeemByISO: "2026-12-31",
  redeemByLabel: "31 December 2026",
  shortName: "11.11 voucher",
  termsShort: "buy by 11 Nov, 2 per person, redeem by 31 Dec",
};

/**
 * Christmas Special Voucher — one foot-soak session for RM20 (usual RM30),
 * sold until 31 December 2026 and valid until 31 May 2027. Goes through the
 * same online voucher flow as the 11.11 offer (per-person cap, pay now and pick
 * a time later), and is also sold over WhatsApp, as on the poster.
 *
 * sellUntil is midnight at the end of 31 December in Kuala Lumpur
 * (2026-12-31T16:00:00Z), like the 11.11 sale — not 00:00Z, which would end it
 * at 8am on the last day. Everything that quotes RM20 keys off this window, so
 * the whole site returns to its standing prices at 00:00 on 1 January 2027
 * without anybody touching it.
 *
 * No per-person limit (the owner's call): `unlimited`, with 20 as the most in one
 * order. And no need to choose a time to buy: `bookLaterByDefault`.
 */
export const CHRISTMAS: VoucherOffer = {
  id: "christmas-2026",
  productId: "c0000000-0000-0000-0000-000000000011",
  slug: "christmas-voucher",
  badge: "Christmas offer",
  title: "Christmas Special Voucher",
  titleZh: "圣诞特别优惠",
  price: "RM20",
  unit: "per session",
  buys: "One 15-minute foot soak.",
  maxPerPerson: 20, // per order — see `unlimited`
  unlimited: true,
  bookLaterByDefault: true,
  sellFrom: new Date("2026-12-01T00:00:00Z"),
  sellUntil: new Date("2026-12-31T16:00:00Z"),
  sellUntilLabel: "31 December 2026",
  redeemByISO: "2027-05-31",
  redeemByLabel: "31 May 2027",
  shortName: "Christmas voucher",
  termsShort: "buy by 31 Dec, as many as you like, redeem by 31 May 2027",
  usualPrice: "RM30",
  whatsappMessage: "Hi Kaki Harmoni! I'd like to get the RM20 Christmas Special Voucher.",
  customBanner: true,
};

const VOUCHERS: VoucherOffer[] = [ELEVEN_ELEVEN, CHRISTMAS];

/**
 * Is this product the voucher that is on sale RIGHT NOW? Such a product is
 * sellable even when its catalogue row is switched off: the row can sit inactive
 * (invisible to anything that lists "active" products) until its sale window
 * opens, then sell by itself — no flag to flip on the day, or flip back after.
 */
export function isLiveVoucherProduct(productId: string | null | undefined, now: Date = new Date()): boolean {
  const live = activeVoucherOffer(now);
  return !!productId && !!live && live.productId === productId;
}

/** The offer whose product this is, or null for anything that isn't a voucher. */
export function voucherOfferForProduct(productId: string | null | undefined): VoucherOffer | null {
  return (productId && VOUCHERS.find((v) => v.productId === productId)) || null;
}

/**
 * The offer on sale now, else the most recent one. For code that must name SOME
 * offer even when none is on sale — recording a back-dated counter sale, say —
 * where the old `?? ELEVEN_ELEVEN` would have picked the wrong, older offer.
 */
export function currentOrLatestVoucherOffer(now: Date = new Date()): VoucherOffer {
  return activeVoucherOffer(now) ?? VOUCHERS[VOUCHERS.length - 1];
}

/** Every voucher offer, oldest first. */
export function allVoucherOffers(): readonly VoucherOffer[] {
  return VOUCHERS;
}

/**
 * Was this offer on sale at a given moment?
 *
 * For recording a sale after the fact: a customer who paid on 10 November and is
 * written down on the 12th bought under the offer, because the offer is judged by
 * when they PAID, not by when staff got round to entering it. Nothing stretches
 * the window — a payment made after sellUntil is still refused.
 */
export function offerOnSaleAt(offer: VoucherOffer, at: Date): boolean {
  return at >= offer.sellFrom && at < offer.sellUntil;
}

/** The voucher offer on sale right now, or null. Takes `now` so it is testable. */
export function activeVoucherOffer(now: Date = new Date()): VoucherOffer | null {
  return VOUCHERS.find((v) => now >= v.sellFrom && now < v.sellUntil) ?? null;
}

/**
 * Whether today is the last day to buy, for copy that can honestly say so.
 *
 * Derived from sellUntil rather than a written-down date, so moving the sale
 * window cannot leave the site shouting "last day" on the wrong one.
 */
export function isLastDayToBuy(offer: VoucherOffer, now: Date = new Date()): boolean {
  const dayStart = new Date(offer.sellUntil.getTime() - 24 * 60 * 60 * 1000);
  return now >= dayStart && now < offer.sellUntil;
}

/** Whole days left to buy, counting today. Never negative. */
export function daysLeftToBuy(offer: VoucherOffer, now: Date = new Date()): number {
  const ms = offer.sellUntil.getTime() - now.getTime();
  return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
}

/**
 * What the persistent nav CTA should say while a voucher offer is on sale.
 *
 * The standing CTA sells the RM30 first visit. During an offer that is the
 * wrong thing for it to be pushing: RM30 competes with the very promotion the
 * page is running, and a nav that argues with the band beneath it costs both.
 * While a voucher is on sale the CTA carries the offer instead, and reverts to
 * RM30 on its own when the window closes — no switch to remember.
 *
 * Returns null when nothing is on sale, which is the signal to use the
 * standing CTA.
 */
export function voucherNavCta(
  now: Date = new Date(),
): { full: string; short: string; href: string } | null {
  const offer = activeVoucherOffer(now);
  if (!offer) return null;
  return {
    full: `${offer.shortName.charAt(0).toUpperCase()}${offer.shortName.slice(1)} — ${offer.price}`,
    short: `${offer.price} Voucher`,
    href: voucherBuyHref(offer),
  };
}

/**
 * Where a "buy the voucher" button goes.
 *
 * Into the ORDINARY booking flow with the voucher preselected — the same place
 * every other price on the site sends people. The band used to sell it inline
 * through a form of its own, which took a name and a number, took payment, and
 * then handed the customer to this flow to type the same details again and
 * pick a time. Two funnels for one purchase; this is the one.
 */
export function voucherBuyHref(offer: VoucherOffer): string {
  return `/?option=${offer.slug}#reserve`;
}

/**
 * Whether the standing first-visit offer should be PAUSED in customer-facing
 * copy, because a voucher sale is running.
 *
 * The RM30 introductory price and an RM11 voucher are both "the cheap way to
 * try us", and shown together the cheaper one makes the dearer one look like
 * a mistake. For the length of the sale the site stops promoting RM30 and
 * leads with the offer instead.
 *
 * This pauses the PROMOTION of it, not the product: the catalogue row, the
 * booking flow and the once-per-person rule in /api/purchases are untouched,
 * so a first visit still prices correctly for anyone who books one. It comes
 * back on its own when the window closes.
 */
export function firstVisitPaused(now: Date = new Date()): boolean {
  return activeVoucherOffer(now) !== null;
}


/**
 * Is this product a voucher, sold ONLY through the voucher flow?
 *
 * A voucher is bought against a phone number with a per-person cap
 * (lib/vouchers.ts). The slot-booking checkout knows nothing about that cap,
 * so if the voucher row appeared in its product picker anyone could book an
 * RM11 soak straight from it, as many times as they liked — the cap would
 * still be enforced on /api/vouchers and simply bypassed everywhere else.
 *
 * It stayed off the picker by accident until now: the picker lists active
 * products and the packages above it were active too. Turning the packages
 * off for the 11.11 promotion is what would have exposed it, which is a poor
 * reason for a price to become reachable.
 */
export function isVoucherProduct(productId: string | null | undefined): boolean {
  return !!productId && VOUCHERS.some((v) => v.productId === productId);
}

/**
 * The offer price for a single soak right now, as it should be shown, or null.
 *
 * One source for every price surface on the site. The 11.11 price was added
 * to the band, the prices page and the ladder one at a time, and each pass
 * missed somewhere — the About CTAs, How It Works, the experience modal — so
 * the site quoted RM30 or RM40 in places while running an RM11 offer. Anything
 * that prints a soak price should ask this rather than decide for itself.
 */
export function soakOfferPrice(now: Date = new Date()): string | null {
  return activeVoucherOffer(now)?.price ?? null;
}

/** Is the Christmas voucher on sale now? Hides package info and drives the banner. */
export function christmasOnSale(now: Date = new Date()): boolean {
  return offerOnSaleAt(CHRISTMAS, now);
}

/** "With the Christmas voucher — buy by 31 Dec, 2 per person, redeem by …", or null when nothing is on sale. */
export function voucherOfferLine(now: Date = new Date()): string | null {
  const offer = activeVoucherOffer(now);
  return offer ? `With the ${offer.shortName} — ${offer.termsShort}` : null;
}

/** "2 per person" for a capped offer, "as many as you like" for an unlimited one. */
export function perPersonLabel(offer: VoucherOffer): string {
  return offer.unlimited ? "as many as you like" : `${offer.maxPerPerson} per person`;
}

/**
 * The "Normal" prepaid soak: a regular soak paid for in advance and used later,
 * recorded by staff at the counter. NOT a VoucherOffer and NOT in VOUCHERS on
 * purpose — it has no sale window, so putting it there would make
 * activeVoucherOffer() return it forever and switch the public site's voucher
 * banners and first-visit pause on permanently. It is staff-only: it lives only
 * in the dashboard form, and its product row is inactive.
 *
 * Valid 6 months from the day paid (the same as packages). Priced from the
 * catalogue row, never from the request.
 */
export const PREPAID_SOAK = {
  id: "standard-prepaid",
  productId: "c0000000-0000-0000-0000-000000000012",
  title: "Prepaid Soak",
  maxPerOrder: 20,
} as const;
