"use client";

import { useEffect, useState } from "react";
import { whatsAppLink } from "@/lib/whatsapp";
import { customerRef } from "@/lib/customer";
import { MARKETING_CONSENT_STAFF_LABEL } from "@/config/consent";
import type { VoucherCustomer } from "@/lib/voucher-customers";

type Voucher = {
  id: string;
  created_at: string;
  phone_normalised: string;
  price_myr: number;
  status: "reserved" | "paid" | "redeemed" | "cancelled";
  expires_on: string;
  paid_at: string | null;
  redeemed_at: string | null;
  voucher_no: string | null;
  notes: string | null;
  purchase_id: string | null;
  // Null when the signup was deleted — the voucher outlives it (ON DELETE SET NULL).
  signups: { name: string; phone: string | null } | null;
  purchases: { booking_date: string | null; booking_time: string | null } | null;
};

type Filter = "unpaid" | "paid" | "redeemed" | "all";

const money = (n: number) => `RM${Number(n).toFixed(2)}`;

// "Today" and every date shown here are Kuala Lumpur's, not the viewer's or the server's.
const todayKL = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Kuala_Lumpur" });

const fmtDay = (ymd: string) =>
  new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const STATUS_STYLE: Record<Voucher["status"], { bg: string; color: string; label: string }> = {
  reserved: { bg: "rgba(201,124,93,0.15)", color: "#8a4a30", label: "Unpaid" },
  paid: { bg: "rgba(46,125,123,0.12)", color: "var(--lagoon-dark)", label: "Paid" },
  redeemed: { bg: "rgba(0,0,0,0.06)", color: "rgba(0,0,0,0.55)", label: "Redeemed" },
  cancelled: { bg: "rgba(0,0,0,0.06)", color: "rgba(0,0,0,0.4)", label: "Cancelled" },
};

type PromoOption = {
  id: string;
  title: string;
  price: string;
  priceNumber: number;
  maxQuantity: number;
  unlimited: boolean;
  redeemByLabel: string;
  window: string;
  isCurrent: boolean;
};

export default function VouchersClient({
  customers,
  promos,
  normal,
}: {
  customers: VoucherCustomer[];
  promos: PromoOption[];
  normal: { price: number; maxQuantity: number };
}) {
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("unpaid");
  const [busyId, setBusyId] = useState<string | null>(null);

  // Walk-in sale form. Closed until asked for: most visits to this page are to
  // mark an online voucher paid, and an open form would push the list down.
  const [walkInOpen, setWalkInOpen] = useState(false);
  // Picking somebody already on file, rather than retyping them. Typing the name or
  // number yourself clears the pick, so what is shown always matches what is sent.
  const [pickQuery, setPickQuery] = useState("");
  const [picked, setPicked] = useState<VoucherCustomer | null>(null);
  const [wName, setWName] = useState("");
  const [wPhone, setWPhone] = useState("");
  const [wQty, setWQty] = useState(1);
  const [wMethod, setWMethod] = useState("cash");
  const [wConsent, setWConsent] = useState(false);
  const [wAfterClose, setWAfterClose] = useState(false);
  // What is being sold: a special promo (which one is picked below) or a normal
  // prepaid soak at the standard price. A discount can be taken off either.
  const [wSaleType, setWSaleType] = useState<"promo" | "normal">("promo");
  const [wOfferId, setWOfferId] = useState(() => (promos.find((p) => p.isCurrent) ?? promos[promos.length - 1])?.id ?? "");
  const [wDiscount, setWDiscount] = useState("0");
  const [wVoucherNos, setWVoucherNos] = useState("");
  const [search, setSearch] = useState("");
  const promo = promos.find((p) => p.id === wOfferId) ?? promos[promos.length - 1];
  const isNormal = wSaleType === "normal";
  const maxQuantity = isNormal ? normal.maxQuantity : promo.maxQuantity;
  const listPrice = isNormal ? normal.price : promo.priceNumber;
  // RM off each voucher, so it can be tied to the till (StoreHub) line for line.
  const discountMyr = Math.max(0, Number(wDiscount) || 0);
  const unitPrice = Math.max(0, Math.round((listPrice - discountMyr) * 100) / 100);
  // The day they paid. Today by default; set earlier for a payment that came in
  // before it was written down — the 11.11 offer is judged by this date.
  const [wSoldOn, setWSoldOn] = useState(() => todayKL());
  const [wSaving, setWSaving] = useState(false);
  const [wDone, setWDone] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const res = await fetch("/api/vouchers");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not load vouchers.");
      setVouchers(data.vouchers);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load vouchers.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function setPaid(v: Voucher, status: "paid" | "reserved") {
    setBusyId(v.id);
    setError(null);
    try {
      const res = await fetch(`/api/vouchers/${v.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not update the voucher.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the voucher.");
    } finally {
      // Reload on success AND failure: a 409 means the row moved on, and the
      // list should show what it is now rather than what we thought.
      await load();
      setBusyId(null);
    }
  }

  // Correcting the date a voucher was redeemed.
  const [dateEditId, setDateEditId] = useState<string | null>(null);
  const [dateEditValue, setDateEditValue] = useState("");

  async function saveRedeemedDate(v: Voucher) {
    setBusyId(v.id);
    setError(null);
    try {
      const res = await fetch(`/api/vouchers/${v.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ redeemed_on: dateEditValue }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not change the date.");
      setDateEditId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change the date.");
    } finally {
      await load();
      setBusyId(null);
    }
  }

  async function redeem(v: Voucher) {
    const who = v.signups?.name ?? "this customer";
    // No undo for this one: it records a visit. Ask first.
    if (!window.confirm(`Mark ${who}'s voucher as redeemed? This records a visit today and can't be undone from here.`)) return;
    setBusyId(v.id);
    setError(null);
    try {
      const res = await fetch(`/api/vouchers/${v.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "redeemed" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not redeem the voucher.");
      setWDone(
        data.visit
          ? `Redeemed ${who}'s voucher and recorded the visit.`
          : `Redeemed ${who}'s voucher. No visit was recorded because the customer record was deleted.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not redeem the voucher.");
    } finally {
      await load();
      setBusyId(null);
    }
  }

  // Correcting a voucher's price, date paid, redeem-by date or note.
  const [editId, setEditId] = useState<string | null>(null);
  const [ePrice, setEPrice] = useState("");
  const [ePaidOn, setEPaidOn] = useState("");
  const [eExpires, setEExpires] = useState("");
  const [eNotes, setENotes] = useState("");
  const [eVoucherNo, setEVoucherNo] = useState("");

  function startEdit(v: Voucher) {
    setEditId(v.id);
    setEPrice(String(Number(v.price_myr)));
    setEPaidOn(v.paid_at ? new Date(v.paid_at).toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" }) : "");
    setEExpires(v.expires_on);
    setENotes(v.notes ?? "");
    setEVoucherNo(v.voucher_no ?? "");
  }

  async function saveEdit(v: Voucher) {
    setBusyId(v.id);
    setError(null);
    setWDone(null);
    try {
      const res = await fetch(`/api/vouchers/${v.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          edit: {
            price_myr: Number(ePrice),
            ...(v.status !== "reserved" && ePaidOn ? { paid_on: ePaidOn } : {}),
            expires_on: eExpires,
            notes: eNotes,
            voucher_no: eVoucherNo,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save those changes.");
      setEditId(null);
      setWDone(
        data.changed.length === 0
          ? "Nothing was changed."
          : `Saved (${data.changed.join(", ")}).${data.sale_updated === false ? " The matching sale record could not be found automatically, so check the sale amount separately." : ""}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save those changes.");
    } finally {
      await load();
      setBusyId(null);
    }
  }

  async function recordWalkIn(e: React.FormEvent) {
    e.preventDefault();
    setWSaving(true);
    setError(null);
    setWDone(null);
    try {
      const res = await fetch("/api/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: wName,
          phone: wPhone,
          quantity: wQty,
          payment_method: wMethod,
          marketing_consent: wConsent,
          sold_on: wSoldOn,
          after_close: !isNormal && wAfterClose,
          sale_type: wSaleType,
          offer_id: isNormal ? undefined : wOfferId,
          discount_myr: discountMyr,
          voucher_nos: wVoucherNos,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not record the sale.");
      const c = data.customer;
      setWDone(
        `Recorded ${data.quantity} voucher${data.quantity === 1 ? "" : "s"} for ${c.name} (${customerRef(c.customer_no)}) — ${money(data.total)} paid${wSoldOn !== todayKL() ? `, dated ${fmtDay(wSoldOn)}` : ""}. ${c.created ? "New customer added." : "Filed against their existing customer record."}`,
      );
      setWName("");
      setWPhone("");
      setWQty(1);
      setWMethod("cash");
      setWConsent(false);
      setWSoldOn(todayKL());
      setWAfterClose(false);
      setWDiscount("0");
      setWVoucherNos("");
      setPicked(null);
      setPickQuery("");
      setWalkInOpen(false);
      await load();
    } catch (err) {
      // Kept open with what was typed, so a refusal (e.g. already at the limit)
      // can be read and fixed rather than retyped.
      setError(err instanceof Error ? err.message : "Could not record the sale.");
    } finally {
      setWSaving(false);
    }
  }

  if (loading) return <p className="text-black/50 text-sm">Loading vouchers…</p>;

  const today = todayKL();
  const live = vouchers.filter((v) => v.status !== "cancelled");
  const unpaid = live.filter((v) => v.status === "reserved");
  const paid = live.filter((v) => v.status === "paid"); // paid, still to be used
  const redeemed = live.filter((v) => v.status === "redeemed");
  const owed = unpaid.reduce((sum, v) => sum + Number(v.price_myr), 0);

  const byStatus =
    filter === "unpaid" ? unpaid : filter === "paid" ? paid : filter === "redeemed" ? redeemed : vouchers;
  // Find a voucher by the number printed on it, or by name or phone.
  const q = search.trim().toLowerCase();
  const shown = q
    ? byStatus.filter((v) =>
        [v.voucher_no ?? "", v.signups?.name ?? "", v.signups?.phone ?? "", v.phone_normalised].join(" ").toLowerCase().includes(q),
      )
    : byStatus;

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-lg px-4 py-3 text-sm" style={{ background: "rgba(201,124,93,0.12)", color: "#8a4a30" }}>
          {error}
        </div>
      )}

      {wDone && (
        <div className="rounded-lg px-4 py-3 text-sm bg-emerald-50 text-emerald-900 border border-emerald-200">{wDone}</div>
      )}

      {!walkInOpen ? (
        <button
          onClick={() => {
            setWalkInOpen(true);
            setWDone(null);
          }}
          className="text-sm font-semibold px-4 py-2 rounded-full text-white"
          style={{ backgroundColor: "var(--lagoon-dark)" }}
        >
          Record a walk-in sale
        </button>
      ) : (
        <form onSubmit={recordWalkIn} className="rounded-2xl border border-black/10 bg-white p-4 sm:p-5 space-y-3">
          <p className="text-sm font-medium">Walk-in voucher sale — already paid at the counter</p>

          <div className="relative">
            <label className="text-sm">
              <span className="block mb-1 text-black/60">Pick an existing customer</span>
              <input
                value={pickQuery}
                onChange={(e) => setPickQuery(e.target.value)}
                placeholder="Search by name, number or KH number"
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm"
              />
            </label>
            {pickQuery.trim() && (
              <ul className="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-black/10 bg-white shadow-md">
                {customers
                  .filter((c) =>
                    [c.name ?? "", c.phone ?? "", customerRef(c.customer_no)]
                      .join(" ")
                      .toLowerCase()
                      .includes(pickQuery.trim().toLowerCase()),
                  )
                  .slice(0, 8)
                  .map((c) => (
                    <li key={c.customer_no}>
                      <button
                        type="button"
                        onClick={() => {
                          setWName(c.name ?? "");
                          setWPhone(c.phone ?? "");
                          setPicked(c);
                          setPickQuery("");
                        }}
                        className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-black/5"
                      >
                        <span className="w-12 shrink-0 text-xs text-black/40">{customerRef(c.customer_no)}</span>
                        <span className="min-w-0 flex-1 truncate font-medium">{c.name ?? "—"}</span>
                        <span className="text-xs text-black/50">{c.phone}</span>
                        <span className="text-xs text-black/40">{c.held > 0 ? `holds ${c.held}` : ""}</span>
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </div>

          {picked && (
            <div className="space-y-1 rounded-lg bg-black/[0.04] px-3 py-2 text-sm">
              <p>
                Using <span className="font-medium">{picked.name}</span> ({customerRef(picked.customer_no)}) — holds{" "}
                {picked.held} voucher{picked.held === 1 ? "" : "s"} already.
              </p>
              {picked.unpaid > 0 && (
                <p className="text-[#8a4a30]">
                  {picked.unpaid} of those {picked.unpaid === 1 ? "is" : "are"} still unpaid. If this payment is for them, close this form
                  and press <b>Mark paid</b> on their rows instead — recording a sale here would count them twice.
                </p>
              )}
              {picked.held >= 2 && picked.unpaid === 0 && (
                <p className="text-[#8a4a30]">They are at the limit of 2, so a new sale will be refused.</p>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              <span className="block mb-1 text-black/60">Name</span>
              <input
                required
                value={wName}
                onChange={(e) => {
                  setWName(e.target.value);
                  setPicked(null);
                }}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm"
              />
            </label>
            <label className="text-sm">
              <span className="block mb-1 text-black/60">Phone</span>
              <input
                required
                inputMode="tel"
                value={wPhone}
                onChange={(e) => {
                  setWPhone(e.target.value);
                  setPicked(null);
                }}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm"
              />
            </label>
            <label className="text-sm sm:col-span-2">
              <span className="block mb-1 text-black/60">Type of sale</span>
              <select
                value={wSaleType}
                onChange={(e) => {
                  setWSaleType(e.target.value as "promo" | "normal");
                  setWQty(1);
                  setWAfterClose(false);
                }}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm bg-white sm:w-72"
              >
                <option value="promo">Special promo voucher</option>
                <option value="normal">Normal prepaid soak — RM{normal.price}</option>
              </select>
            </label>
            {!isNormal && (
              <label className="text-sm sm:col-span-2">
                <span className="block mb-1 text-black/60">Which promo</span>
                <select
                  value={wOfferId}
                  onChange={(e) => {
                    setWOfferId(e.target.value);
                    setWQty(1);
                  }}
                  className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm bg-white sm:w-72"
                >
                  {promos.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} — {p.price}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="text-sm">
              <span className="block mb-1 text-black/60">Discount per voucher, RM (optional)</span>
              <input
                type="number"
                min={0}
                max={listPrice}
                step="0.01"
                value={wDiscount}
                onChange={(e) => setWDiscount(e.target.value)}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm"
              />
            </label>
            <label className="text-sm">
              <span className="block mb-1 text-black/60">How many vouchers</span>
              <select
                value={wQty}
                onChange={(e) => setWQty(Number(e.target.value))}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm bg-white"
              >
                {Array.from({ length: maxQuantity }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "1 voucher" : `${n} vouchers`}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm sm:col-span-2">
              <span className="block mb-1 text-black/60">Date they paid</span>
              <input
                type="date"
                required
                max={todayKL()}
                value={wSoldOn}
                onChange={(e) => e.target.value && setWSoldOn(e.target.value)}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm sm:w-48"
              />
              <span className="mt-1 block text-xs text-black/50">
                {isNormal
                  ? "Today unless the payment came in earlier — any past date is fine."
                  : `Today unless the payment came in earlier. ${promo.title} counts payments made ${promo.window}.`}
              </span>
            </label>
            <label className="text-sm sm:col-span-2">
              <span className="block mb-1 text-black/60">Voucher no. (optional)</span>
              <input
                value={wVoucherNos}
                onChange={(e) => setWVoucherNos(e.target.value)}
                placeholder={wQty > 1 ? `${wQty} numbers, separated by commas` : "The number printed on the voucher"}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm"
              />
              <span className="mt-1 block text-xs text-black/50">
                One number per voucher. Leave blank to add them later with Edit on each voucher.
              </span>
            </label>
            <label className="text-sm">
              <span className="block mb-1 text-black/60">Paid by</span>
              <select
                value={wMethod}
                onChange={(e) => setWMethod(e.target.value)}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm bg-white"
              >
                <option value="cash">Cash</option>
                <option value="duitnow">DuitNow / e-wallet</option>
                <option value="card">Card</option>
              </select>
            </label>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={wConsent} onChange={(e) => setWConsent(e.target.checked)} />
            <span>{MARKETING_CONSENT_STAFF_LABEL}</span>
          </label>
          {!isNormal && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={wAfterClose} onChange={(e) => setWAfterClose(e.target.checked)} />
              <span>
                Honour the {promo.title} price after the offer closed
                <span className="block text-xs text-black/50">
                  Only for a sale you are choosing to honour. {promo.unlimited ? "" : "The per-person limit still applies, and "}The sale is noted as honoured late.
                </span>
              </span>
            </label>
          )}
          <p className="text-xs text-black/50">
            {isNormal
              ? "No limit on how many, and valid for 6 months from the day they paid."
              : `${promo.unlimited ? "No per-person limit on this offer" : "Counts toward the per-person limit on this phone number"}, and is redeemable until ${promo.redeemByLabel}.`}
          </p>
          <p className="text-sm">
            Each voucher: <b>{money(unitPrice)}</b>
            {discountMyr > 0 ? ` (${money(listPrice)} less ${money(discountMyr)})` : ""} · Total <b>{money(unitPrice * wQty)}</b>
            {discountMyr > 0 && wQty > 1 ? ` · ${money(discountMyr * wQty)} off in all` : ""}
          </p>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={() => setWalkInOpen(false)} className="text-sm px-4 py-2 rounded-lg text-black/50">
              Cancel
            </button>
            <button
              type="submit"
              disabled={wSaving}
              className="text-sm font-semibold px-4 py-2 rounded-full text-white disabled:opacity-50"
              style={{ backgroundColor: "var(--lagoon)" }}
            >
              {wSaving ? "Recording…" : "Record sale"}
            </button>
          </div>
        </form>
      )}

      <div className="grid gap-3 grid-cols-2 md:grid-cols-5">
        <Metric label="Claimed" value={String(live.length)} />
        <Metric label="Unpaid" value={String(unpaid.length)} accent="#8a4a30" />
        <Metric label="To redeem" value={String(paid.length)} />
        <Metric label="Redeemed" value={String(redeemed.length)} />
        <Metric label="Still to collect" value={money(owed)} accent="#8a4a30" />
      </div>

      <div className="flex gap-2">
        {(["unpaid", "paid", "redeemed", "all"] as Filter[]).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className="text-sm font-medium px-4 py-1.5 rounded-full border border-black/10 capitalize"
            style={filter === f ? { background: "var(--lagoon)", color: "white", borderColor: "transparent" } : undefined}
          >
            {f}
          </button>
        ))}
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Find by voucher no., name or phone"
          className="ml-auto min-w-0 flex-1 rounded-full border border-black/10 bg-white px-4 py-1.5 text-sm sm:max-w-xs"
        />
      </div>

      <div className="rounded-2xl border border-black/5 bg-white/70 overflow-hidden">
        {shown.length === 0 ? (
          <p className="px-6 py-6 text-black/50 text-sm">
            {filter === "unpaid" ? "Nothing waiting for payment." : "No vouchers here yet."}
          </p>
        ) : (
          <ul className="divide-y divide-black/5">
            {shown.map((v) => {
              const st = STATUS_STYLE[v.status];
              const phone = v.signups?.phone ?? null;
              const expired = v.expires_on < today;
              const slot =
                v.purchases?.booking_date
                  ? `Booked ${fmtDay(v.purchases.booking_date)}${v.purchases.booking_time ? ` · ${v.purchases.booking_time.slice(0, 5)}` : ""}`
                  : "No slot yet";
              return (
                <li key={v.id} className="flex flex-wrap items-center gap-3 px-6 py-4">
                  <div className="flex-1 min-w-[200px]">
                    <p className="font-medium" style={{ color: "var(--ink)" }}>
                      {v.signups?.name ?? "Deleted signup"}
                    </p>
                    <p className="text-sm text-black/50">
                      {phone ?? `+${v.phone_normalised}`} · {money(v.price_myr)} · claimed {fmtDate(v.created_at)}
                      {v.voucher_no && (
                        <>
                          {" "}
                          · Voucher no. <span className="font-semibold text-black/70">{v.voucher_no}</span>
                        </>
                      )}
                    </p>
                    <p className="text-sm text-black/50">
                      {v.status === "redeemed" && v.redeemed_at ? `Redeemed ${fmtDate(v.redeemed_at)} · ` : ""}
                      {slot} · redeem by {fmtDay(v.expires_on)}
                      {expired && v.status !== "redeemed" && (
                        <span className="font-semibold" style={{ color: "#8a4a30" }}> (expired)</span>
                      )}
                    </p>
                  </div>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-full" style={{ background: st.bg, color: st.color }}>
                    {st.label}
                  </span>
                  {phone && (
                    <a
                      href={whatsAppLink(phone, "")}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm font-medium px-3 py-1.5 rounded-lg border border-black/10 hover:bg-black/5"
                    >
                      WhatsApp
                    </a>
                  )}
                  {v.status === "reserved" && (
                    <button
                      onClick={() => setPaid(v, "paid")}
                      disabled={busyId === v.id}
                      className="text-sm font-semibold px-4 py-2 rounded-full text-white disabled:opacity-50"
                      style={{ backgroundColor: "var(--lagoon)" }}
                    >
                      {busyId === v.id ? "Saving…" : "Mark paid"}
                    </button>
                  )}
                  {v.status === "redeemed" && v.redeemed_at && (
                    dateEditId === v.id ? (
                      <span className="flex items-center gap-2">
                        <input
                          type="date"
                          value={dateEditValue}
                          max={todayKL()}
                          onChange={(e) => setDateEditValue(e.target.value)}
                          className="rounded-lg border border-black/10 px-2 py-1 text-sm"
                        />
                        <button
                          onClick={() => saveRedeemedDate(v)}
                          disabled={busyId === v.id || !dateEditValue}
                          className="text-sm font-semibold px-3 py-1.5 rounded-full text-white disabled:opacity-50"
                          style={{ backgroundColor: "var(--lagoon)" }}
                        >
                          {busyId === v.id ? "Saving…" : "Save"}
                        </button>
                        <button onClick={() => setDateEditId(null)} className="text-sm px-2 py-1.5 text-black/50">
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        onClick={() => {
                          setDateEditId(v.id);
                          setDateEditValue(
                            new Date(v.redeemed_at as string).toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" }),
                          );
                        }}
                        className="text-sm px-3 py-1.5 rounded-lg text-black/50 hover:bg-black/5"
                      >
                        Change date
                      </button>
                    )
                  )}
                  {v.status === "paid" && (
                    <button
                      onClick={() => redeem(v)}
                      disabled={busyId === v.id || expired}
                      title={expired ? "Past its redeem-by date" : undefined}
                      className="text-sm font-semibold px-4 py-2 rounded-full text-white disabled:opacity-50"
                      style={{ backgroundColor: "var(--lagoon-dark)" }}
                    >
                      {busyId === v.id ? "Saving…" : "Mark redeemed"}
                    </button>
                  )}
                  {v.status === "paid" && (
                    <button
                      onClick={() => setPaid(v, "reserved")}
                      disabled={busyId === v.id}
                      className="text-sm px-3 py-1.5 rounded-lg text-black/50 hover:bg-black/5 disabled:opacity-50"
                    >
                      {busyId === v.id ? "Saving…" : "Undo paid"}
                    </button>
                  )}
                  {v.status !== "cancelled" && (
                    <button
                      onClick={() => (editId === v.id ? setEditId(null) : startEdit(v))}
                      className="text-sm px-3 py-1.5 rounded-lg text-black/50 hover:bg-black/5"
                    >
                      {editId === v.id ? "Close" : "Edit"}
                    </button>
                  )}
                  {editId === v.id && (
                    <div className="mt-2 w-full space-y-3 rounded-xl bg-black/[0.03] p-4">
                      <div className="grid gap-3 sm:grid-cols-3">
                        <label className="text-sm">
                          <span className="mb-1 block text-black/60">Price paid, RM</span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={ePrice}
                            onChange={(e) => setEPrice(e.target.value)}
                            className="w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm"
                          />
                        </label>
                        {v.status !== "reserved" && (
                          <label className="text-sm">
                            <span className="mb-1 block text-black/60">Date they paid</span>
                            <input
                              type="date"
                              max={todayKL()}
                              value={ePaidOn}
                              onChange={(e) => setEPaidOn(e.target.value)}
                              className="w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm"
                            />
                          </label>
                        )}
                        <label className="text-sm">
                          <span className="mb-1 block text-black/60">Redeem by</span>
                          <input
                            type="date"
                            value={eExpires}
                            onChange={(e) => setEExpires(e.target.value)}
                            className="w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm"
                          />
                        </label>
                      </div>
                      <label className="block text-sm">
                        <span className="mb-1 block text-black/60">Voucher no. (the number printed on it)</span>
                        <input
                          value={eVoucherNo}
                          maxLength={40}
                          onChange={(e) => setEVoucherNo(e.target.value)}
                          placeholder="e.g. CH-0042"
                          className="w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm sm:w-72"
                        />
                      </label>
                      <label className="block text-sm">
                        <span className="mb-1 block text-black/60">Note</span>
                        <input
                          value={eNotes}
                          maxLength={500}
                          onChange={(e) => setENotes(e.target.value)}
                          className="w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm"
                        />
                      </label>
                      <p className="text-xs text-black/50">
                        Changing the price also corrects the sale record, so your sales totals stay in step. To change the
                        customer&apos;s name or phone, edit the customer.
                      </p>
                      <div className="flex justify-end gap-2">
                        <button onClick={() => setEditId(null)} className="px-3 py-1.5 text-sm text-black/50">
                          Cancel
                        </button>
                        <button
                          onClick={() => saveEdit(v)}
                          disabled={busyId === v.id}
                          className="rounded-full px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                          style={{ backgroundColor: "var(--lagoon)" }}
                        >
                          {busyId === v.id ? "Saving…" : "Save changes"}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="rounded-xl p-4" style={{ background: "rgba(255,255,255,0.7)" }}>
      <p className="text-xs text-black/50">{label}</p>
      <p className="text-2xl font-semibold mt-1" style={{ color: accent ?? "var(--lagoon-dark)" }}>
        {value}
      </p>
    </div>
  );
}
