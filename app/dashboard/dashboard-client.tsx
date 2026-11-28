"use client";

import { useEffect, useMemo, useState } from "react";
import { whatsAppLink } from "@/lib/whatsapp";
import { formatSlotTime } from "@/lib/slots";
import { customerRef } from "@/lib/customer";
import { draftFollowup } from "@/lib/followup";

interface Signup {
  id: string;
  created_at: string;
  name: string;
  email: string;
  phone: string | null;
  referral_source: string | null;
  status: string;
  lead_score: number | null;
  lead_score_review_status: string | null;
  customer_no: number | null;
  /** Agreed to offers on WhatsApp. Absent until migration 0025 is applied. */
  marketing_consent?: boolean | null;
  marketing_consent_at?: string | null;
  marketing_consent_source?: string | null;
}

interface Purchase {
  id: string;
  signup_id: string;
  amount_myr: number;
  status: string;
  visit_status: string;
  booking_date: string | null;
  booking_time: string | null;
}

interface OrderItem {
  purchase_id: string;
  product_name: string;
  quantity: number;
  unit_price_myr: number;
  line_total_myr: number;
}

type ReviewFilter = "all" | "unreviewed" | "approved" | "flagged";

const REVIEW_FILTERS: { value: ReviewFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "unreviewed", label: "Unreviewed" },
  { value: "approved", label: "Approved" },
  { value: "flagged", label: "Flagged" },
];

export default function DashboardClient({ canDelete = false }: { canDelete?: boolean }) {
  const [signups, setSignups] = useState<Signup[] | null>(null);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{
    name: string;
    phone: string;
    status: string;
    consent: boolean;
    consentSource: "paper_form" | "whatsapp";
  }>({
    name: "",
    phone: "",
    status: "signed_up",
    consent: false,
    consentSource: "paper_form",
  });
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Signup | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("all");
  const [updatingReviewId, setUpdatingReviewId] = useState<string | null>(null);

  // Draft follow-up (Sprint 5): generate text, let staff edit, human approves before any send.
  const [followupTarget, setFollowupTarget] = useState<Signup | null>(null);
  const [followupText, setFollowupText] = useState("");
  const [copied, setCopied] = useState(false);

  async function load() {
    setError(null);
    try {
      const res = await fetch("/api/signups");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load signups.");
      setSignups(data.signups);
      setPurchases(data.purchases);
      setOrderItems(data.order_items ?? []);
    } catch {
      setError("Could not load the dashboard. Please refresh.");
      setSignups([]);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function startEdit(s: Signup) {
    setEditingId(s.id);
    setDraft({
      name: s.name,
      phone: s.phone ?? "",
      status: s.status,
      consent: s.marketing_consent === true,
      consentSource: "paper_form",
    });
  }

  async function saveEdit(id: string) {
    const before = signups?.find((s) => s.id === id);
    const wasAgreed = before?.marketing_consent === true;
    const consentChanged = !!before?.customer_no && draft.consent !== wasAgreed;

    // Taking consent away is "they asked us to stop" — confirm it, so an
    // untick by mistake does not silently end someone's offers.
    if (consentChanged && !draft.consent) {
      const ok = window.confirm(
        `Record that ${before?.name ?? "this customer"} has asked us to stop sending offers on WhatsApp?`,
      );
      if (!ok) return;
    }

    setSavingId(id);
    try {
      const res = await fetch(`/api/signups/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: draft.name, phone: draft.phone, status: draft.status }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSignups((prev) => prev!.map((s) => (s.id === id ? data.signup : s)));

      // Consent goes through the same routes as the Offers permission page, so
      // the date, the source and the audit trail are written exactly as they
      // are there — and it applies to every sign-up sharing this customer
      // number, so the list is reloaded afterwards.
      if (consentChanged && before?.customer_no) {
        const consentRes = draft.consent
          ? await fetch("/api/consent", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ customer_nos: [before.customer_no], source: draft.consentSource }),
            })
          : await fetch("/api/consent", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ customer_no: before.customer_no }),
            });
        if (!consentRes.ok) {
          setEditingId(null);
          setError("Your changes were saved, but the offers permission could not be updated. Please try again.");
          return;
        }
        await load();
      }
      setEditingId(null);
    } catch {
      setError("Could not save changes. Please try again.");
    } finally {
      setSavingId(null);
    }
  }

  async function updateReview(id: string, review_status: string) {
    setUpdatingReviewId(id);
    try {
      const res = await fetch(`/api/signups/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ review_status }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSignups((prev) => prev!.map((s) => (s.id === id ? data.signup : s)));
    } catch {
      setError("Could not update the review status. Please try again.");
    } finally {
      setUpdatingReviewId(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/signups/${deleteTarget.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      setSignups((prev) => prev!.filter((s) => s.id !== deleteTarget.id));
      setPurchases((prev) => prev.filter((p) => p.signup_id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch {
      setError("Could not delete this signup. Please try again.");
    } finally {
      setDeleting(false);
    }
  }

  const [updatingPurchaseId, setUpdatingPurchaseId] = useState<string | null>(null);

  async function updatePurchase(purchaseId: string, updates: { status?: string; visit_status?: string }) {
    setUpdatingPurchaseId(purchaseId);
    try {
      const res = await fetch(`/api/purchases/${purchaseId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setPurchases((prev) => prev.map((p) => (p.id === purchaseId ? data.purchase : p)));
    } catch {
      setError("Could not update this purchase. Please try again.");
    } finally {
      setUpdatingPurchaseId(null);
    }
  }

  function openFollowup(s: Signup) {
    const p = purchases.find((pu) => pu.signup_id === s.id);
    const text = draftFollowup({
      name: s.name,
      referral_source: s.referral_source,
      status: s.status,
      lead_score: s.lead_score,
      has_booking: !!(p?.booking_date && p?.booking_time),
      pending_payment: p?.status === "pending_payment",
    });
    setFollowupTarget(s);
    setFollowupText(text);
    setCopied(false);
  }

  async function copyFollowup() {
    try {
      await navigator.clipboard.writeText(followupText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  const totalSignups = signups?.length ?? 0;
  const totalPurchases = purchases.length;
  const conversionPct = totalSignups > 0 ? Math.round((totalPurchases / totalSignups) * 100) : 0;
  const awaitingFollowUp = signups?.filter((s) => s.status !== "converted").length ?? 0;
  const pendingPayments = purchases.filter((p) => p.status === "pending_payment").length;
  const noShows = purchases.filter((p) => p.visit_status === "no_show").length;

  const visibleSignups = useMemo(() => {
    if (!signups) return [];
    if (reviewFilter === "all") return signups;
    return signups.filter((s) => (s.lead_score_review_status ?? "unreviewed") === reviewFilter);
  }, [signups, reviewFilter]);

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm px-4 py-3">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-black/10 overflow-hidden text-sm">
          {REVIEW_FILTERS.map((f) => {
            const active = reviewFilter === f.value;
            const count =
              f.value === "all"
                ? signups?.length ?? 0
                : signups?.filter((s) => (s.lead_score_review_status ?? "unreviewed") === f.value).length ?? 0;
            return (
              <button
                key={f.value}
                onClick={() => setReviewFilter(f.value)}
                className="px-3 py-1.5 font-medium transition border-r border-black/10 last:border-r-0"
                style={active ? { background: "var(--lagoon)", color: "white" } : { color: "rgba(0,0,0,0.6)" }}
              >
                {f.label}
                <span className={active ? "ml-1 opacity-80" : "ml-1 text-black/35"}>{count}</span>
              </button>
            );
          })}
        </div>

        <a
          href="/api/export/csv"
          className="text-sm font-medium px-3 py-1.5 rounded-lg border border-black/10 hover:bg-black/5 inline-flex items-center gap-1.5"
        >
          <DownloadIcon />
          Export CSV
        </a>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Counter label="Total signups" value={totalSignups} />
        <Counter label="Total purchases" value={totalPurchases} />
        <Counter label="Conversion" value={`${conversionPct}%`} />
        <Counter label="Awaiting follow-up" value={awaitingFollowUp} accent="clay" />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Counter label="Pending payment" value={pendingPayments} accent="clay" />
        <Counter label="No-shows" value={noShows} accent="clay" />
      </div>

      <FunnelChart totalSignups={totalSignups} totalPurchases={totalPurchases} />

      <div className="bg-white/80 rounded-2xl border border-black/5 overflow-hidden">
        {signups === null ? (
          <div className="p-6 space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-10 bg-black/5 rounded animate-pulse" />
            ))}
          </div>
        ) : signups.length === 0 ? (
          <div className="p-10 text-center text-black/50">
            No signups yet. Once someone signs up on the landing page, they&apos;ll show up here.
          </div>
        ) : visibleSignups.length === 0 ? (
          <div className="p-10 text-center text-black/50">
            No {reviewFilter} leads. Try a different filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            {/* ONE table, two shapes. Eight columns need 820px, which is twice
                a phone; below md every row restacks into a card, each cell
                labelled by the header it lost. Same markup either way — a
                separate mobile list would be a second place to update, and
                sooner or later one of them would be missing a column.

                On md and up the scroll container still matters: without it the
                Actions column was pushed off the right edge and could not be
                reached at all. The Offers column (WhatsApp marketing consent)
                is the eighth, so the minimum width grew from 720 to 820. */}
            <table className="block w-full text-sm md:table md:min-w-0">
            <thead className="hidden md:table-header-group">
              <tr className="text-left text-black/50 border-b border-black/5">
                {/* Email lives under the name rather than in its own column.
                    Eight columns did not fit, and pinning Actions to the right
                    only traded one hidden column for another — it covered Lead
                    score. Seven columns fit, so nothing is hidden or overlaid. */}
                <th className="px-2.5 py-3 font-medium">Name</th>
                <th className="px-2.5 py-3 font-medium">Source</th>
                <th className="px-2.5 py-3 font-medium">Status</th>
                <th className="px-2.5 py-3 font-medium">Offers</th>
                <th className="px-2.5 py-3 font-medium">Visit</th>
                <th className="px-2.5 py-3 font-medium">Lead score</th>
                <th className="px-2.5 py-3 font-medium">Signed up</th>
                <th className="px-2.5 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="block space-y-3 p-3 md:table-row-group md:space-y-0 md:p-0">
              {visibleSignups.map((s) => {
                const isEditing = editingId === s.id;
                const reviewStatus = s.lead_score_review_status ?? "unreviewed";
                const reviewBusy = updatingReviewId === s.id;
                return (
                  <tr
                    key={s.id}
                    className="block rounded-xl border border-black/10 bg-white p-1 shadow-sm md:table-row md:rounded-none md:border-0 md:border-b md:border-black/5 md:bg-transparent md:p-0 md:shadow-none md:last:border-0"
                  >
                    <Cell label="Name" className="md:max-w-[220px]">
                      {isEditing ? (
                        <input
                          value={draft.name}
                          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                          className="rounded border border-black/10 px-2 py-1 w-full"
                        />
                      ) : (
                        <>
                          {/* The permanent customer number, above the name so
                              it reads first when you're looking someone up
                              from a card or over the phone. */}
                          <span className="block font-mono text-[11px] font-semibold tracking-wide text-black/45">
                            {customerRef(s.customer_no)}
                          </span>
                          <span className="block font-medium">{s.name}</span>
                          {s.email && (
                            <span className="block text-xs text-black/50 break-words">{s.email}</span>
                          )}
                        </>
                      )}
                    </Cell>
                    <Cell label="Source" className="text-black/70">{s.referral_source ?? "—"}</Cell>
                    <Cell label="Status">
                      {isEditing ? (
                        <select
                          value={draft.status}
                          onChange={(e) => setDraft({ ...draft, status: e.target.value })}
                          className="rounded border border-black/10 px-2 py-1"
                        >
                          <option value="signed_up">signed_up</option>
                          <option value="converted">converted</option>
                        </select>
                      ) : (
                        <StatusBadge status={s.status} />
                      )}
                      {isEditing && (
                        <input
                          value={draft.phone}
                          onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                          placeholder="Phone"
                          className="mt-1 rounded border border-black/10 px-2 py-1 w-full text-xs"
                        />
                      )}
                    </Cell>
                    <Cell label="Offers (WhatsApp)">
                      {isEditing ? (
                        s.customer_no ? (
                          <div className="space-y-1">
                            <label className="flex items-start gap-1.5 text-xs">
                              <input
                                type="checkbox"
                                checked={draft.consent}
                                onChange={(e) => setDraft({ ...draft, consent: e.target.checked })}
                                className="mt-0.5"
                              />
                              <span>Agreed to offers on WhatsApp</span>
                            </label>
                            {draft.consent && s.marketing_consent !== true && (
                              <select
                                value={draft.consentSource}
                                onChange={(e) =>
                                  setDraft({ ...draft, consentSource: e.target.value as "paper_form" | "whatsapp" })
                                }
                                className="w-full rounded border border-black/10 px-1.5 py-1 text-xs"
                                aria-label="How they agreed"
                              >
                                <option value="paper_form">Ticked on paper</option>
                                <option value="whatsapp">Said yes on WhatsApp</option>
                              </select>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-black/45">
                            No customer number yet, so consent cannot be recorded here.
                          </span>
                        )
                      ) : (
                        <ConsentBadge signup={s} />
                      )}
                    </Cell>
                    <Cell label="Visit" className="text-black/70 text-xs">
                      {(() => {
                        const p = purchases.find((pu) => pu.signup_id === s.id);
                        if (!p) return "—";
                        return (
                          <div className="space-y-1">
                            {p.booking_date && p.booking_time ? (
                              <div>
                                {new Date(p.booking_date + "T00:00:00").toLocaleDateString(undefined, {
                                  month: "short",
                                  day: "numeric",
                                })}
                                <span className="text-black/50"> · {formatSlotTime(p.booking_time)}</span>
                              </div>
                            ) : (
                              <div className="text-black/40">No slot picked yet</div>
                            )}
                            <div className="flex flex-wrap gap-1">
                              {p.status === "pending_payment" ? (
                                <span className="inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800">
                                  Pending payment
                                </span>
                              ) : (
                                <span className="inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-green-100 text-green-800">
                                  Paid
                                </span>
                              )}
                              {p.visit_status === "no_show" && (
                                <span className="inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-red-100 text-red-800">
                                  No-show
                                </span>
                              )}
                              {p.visit_status === "attended" && (
                                <span className="inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-green-100 text-green-800">
                                  Attended
                                </span>
                              )}
                            </div>
                            {(() => {
                              const items = orderItems.filter((oi) => oi.purchase_id === p.id);
                              if (items.length === 0) {
                                return (
                                  <div className="font-medium text-black/70">
                                    RM{Number(p.amount_myr).toFixed(2)}
                                  </div>
                                );
                              }
                              return (
                                <ul className="space-y-0.5 pt-0.5">
                                  {items.map((oi, idx) => (
                                    <li key={idx}>
                                      {oi.quantity}× {oi.product_name}
                                      <span className="text-black/35">
                                        {" "}
                                        · RM{Number(oi.line_total_myr).toFixed(2)}
                                      </span>
                                    </li>
                                  ))}
                                  <li className="font-medium text-black/70">
                                    Total RM{Number(p.amount_myr).toFixed(2)}
                                  </li>
                                </ul>
                              );
                            })()}
                          </div>
                        );
                      })()}
                    </Cell>
                    <Cell label="Lead score">
                      <div className="space-y-1.5">
                        <ScoreBadge score={s.lead_score} />
                        <div className="flex items-center gap-1">
                          <ReviewBadge status={reviewStatus} />
                          {!isEditing && (
                            <div className="flex gap-0.5">
                              {reviewStatus !== "approved" && (
                                <button
                                  onClick={() => updateReview(s.id, "approved")}
                                  disabled={reviewBusy}
                                  title="Approve lead"
                                  className="text-[11px] leading-none px-1.5 py-1 rounded border border-green-200 text-green-700 disabled:opacity-50"
                                >
                                  ✓
                                </button>
                              )}
                              {reviewStatus !== "flagged" && (
                                <button
                                  onClick={() => updateReview(s.id, "flagged")}
                                  disabled={reviewBusy}
                                  title="Flag lead"
                                  className="text-[11px] leading-none px-1.5 py-1 rounded border border-amber-200 text-amber-700 disabled:opacity-50"
                                >
                                  ⚑
                                </button>
                              )}
                              {reviewStatus !== "unreviewed" && (
                                <button
                                  onClick={() => updateReview(s.id, "unreviewed")}
                                  disabled={reviewBusy}
                                  title="Reset to unreviewed"
                                  className="text-[11px] leading-none px-1.5 py-1 rounded border border-black/10 text-black/50 disabled:opacity-50"
                                >
                                  ↺
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </Cell>
                    <Cell label="Signed up" className="text-black/50 text-xs">
                      {new Date(s.created_at).toLocaleDateString()}
                      <div className="text-black/35">{daysAgo(s.created_at)}</div>
                    </Cell>
                    <Cell label="Actions" className="md:align-top">
                      {/* Stacked, not in a row. Five buttons side by side made the
                          Actions column wider than the rest of the table put
                          together, so the rows ran off the screen and scrolling
                          to reach a button lost the customer's name. One column
                          of equal-width buttons keeps the whole row on screen.
                          On a phone the row is a card, where wrapping reads
                          better than a tall stack. */}
                      <div className="flex flex-wrap gap-1.5 md:ml-auto md:w-28 md:flex-col md:flex-nowrap md:[&>button]:w-full">
                      {isEditing ? (
                        <>
                          <button
                            onClick={() => saveEdit(s.id)}
                            disabled={savingId === s.id}
                            className="text-xs font-medium px-2 py-1 rounded text-white"
                            style={{ background: "var(--lagoon)" }}
                          >
                            {savingId === s.id ? "Saving…" : "Save"}
                          </button>
                          <button
                            onClick={() => setEditingId(null)}
                            className="text-xs font-medium px-2 py-1 rounded border border-black/10"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          {(() => {
                            const p = purchases.find((pu) => pu.signup_id === s.id);
                            const busy = updatingPurchaseId === p?.id;
                            return (
                              <>
                                {/* Same trap as the visit buttons below: this
                                    used to vanish once tapped, so money marked
                                    received in error stayed that way. It now
                                    reads "Paid" when confirmed and taking it
                                    back is one tap. */}
                                {p && (
                                  <button
                                    onClick={() =>
                                      updatePurchase(p.id, {
                                        status:
                                          p.status === "confirmed" ? "pending_payment" : "confirmed",
                                      })
                                    }
                                    disabled={busy}
                                    title={
                                      p.status === "confirmed"
                                        ? "Tap to undo — back to awaiting payment"
                                        : "Mark this payment as received"
                                    }
                                    aria-pressed={p.status === "confirmed"}
                                    className="text-xs font-medium px-2 py-1 rounded border border-transparent text-white disabled:opacity-60"
                                    style={{
                                      background:
                                        p.status === "confirmed" ? "var(--lagoon-dark)" : "var(--lagoon)",
                                    }}
                                  >
                                    {busy ? "…" : p.status === "confirmed" ? "Paid ✓" : "Mark paid"}
                                  </button>
                                )}
                                {/* Attended / No-show used to appear ONLY while
                                    a visit was still "upcoming", so the first
                                    tap was permanent — mark someone attended by
                                    mistake and there was no way back from this
                                    screen. That is the worst possible shape for
                                    a control staff use on a busy morning with a
                                    queue at the counter.

                                    Both buttons now stay visible whatever the
                                    status, with the current one filled in, and
                                    tapping the one already set puts the visit
                                    back to upcoming. Every state is reachable
                                    from every other. */}
                                {p && (
                                  <>
                                    <button
                                      onClick={() =>
                                        updatePurchase(p.id, {
                                          visit_status:
                                            p.visit_status === "attended" ? "upcoming" : "attended",
                                        })
                                      }
                                      disabled={busy}
                                      title={
                                        p.visit_status === "attended"
                                          ? "Tap to undo — back to upcoming"
                                          : "Mark this visit as attended"
                                      }
                                      aria-pressed={p.visit_status === "attended"}
                                      className={`text-xs font-medium px-2 py-1 rounded border disabled:opacity-60 ${
                                        p.visit_status === "attended"
                                          ? "border-green-600 bg-green-600 text-white"
                                          : "border-green-200 text-green-700"
                                      }`}
                                    >
                                      Attended
                                    </button>
                                    <button
                                      onClick={() =>
                                        updatePurchase(p.id, {
                                          visit_status:
                                            p.visit_status === "no_show" ? "upcoming" : "no_show",
                                        })
                                      }
                                      disabled={busy}
                                      title={
                                        p.visit_status === "no_show"
                                          ? "Tap to undo — back to upcoming"
                                          : "Mark this visit as a no-show"
                                      }
                                      aria-pressed={p.visit_status === "no_show"}
                                      className={`text-xs font-medium px-2 py-1 rounded border disabled:opacity-60 ${
                                        p.visit_status === "no_show"
                                          ? "border-red-600 bg-red-600 text-white"
                                          : "border-red-200 text-red-700"
                                      }`}
                                    >
                                      No-show
                                    </button>
                                  </>
                                )}
                              </>
                            );
                          })()}
                          {s.status !== "converted" && (
                            <button
                              onClick={() => openFollowup(s)}
                              className="text-xs font-medium px-2 py-1 rounded text-white"
                              style={{ background: "#25D366" }}
                            >
                              Draft follow-up
                            </button>
                          )}
                          <button
                            onClick={() => startEdit(s)}
                            className="text-xs font-medium px-2 py-1 rounded border border-black/10"
                          >
                            Edit
                          </button>
                          {canDelete && (
                            <button
                              onClick={() => setDeleteTarget(s)}
                              className="text-xs font-medium px-2 py-1 rounded border border-red-200 text-red-700"
                            >
                              Delete
                            </button>
                          )}
                        </>
                      )}
                      </div>
                    </Cell>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {followupTarget && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center p-6 z-50">
          <div className="bg-white rounded-2xl p-6 max-w-lg w-full space-y-4">
            <div>
              <h2 className="font-display text-lg font-semibold">
                Draft follow-up · {followupTarget.name}
              </h2>
              <p className="text-sm text-black/55 mt-1">
                Review and edit before sending. Nothing goes out until you approve it — this just
                opens WhatsApp with your message ready to send.
              </p>
            </div>

            <textarea
              value={followupText}
              onChange={(e) => setFollowupText(e.target.value)}
              rows={5}
              className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm focus:outline-none focus:ring-2"
              style={{ ["--tw-ring-color" as string]: "var(--lagoon)" }}
            />

            {!followupTarget.phone && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs px-3 py-2">
                No phone number on file for this lead — copy the message and send it another way.
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              <button
                onClick={() => setFollowupTarget(null)}
                className="text-sm px-3 py-1.5 rounded border border-black/10"
              >
                Cancel
              </button>
              <button
                onClick={copyFollowup}
                className="text-sm px-3 py-1.5 rounded border border-black/10 hover:bg-black/5"
              >
                {copied ? "Copied!" : "Copy"}
              </button>
              {followupTarget.phone && (
                <a
                  href={whatsAppLink(followupTarget.phone, followupText)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setFollowupTarget(null)}
                  className="text-sm px-3 py-1.5 rounded text-white font-medium inline-flex items-center gap-1.5"
                  style={{ background: "#25D366" }}
                >
                  Approve &amp; open WhatsApp
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center p-6 z-50">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full space-y-4">
            <h2 className="font-display text-lg font-semibold">Delete this signup?</h2>
            <p className="text-sm text-black/60">
              This permanently removes <strong>{deleteTarget.name}</strong> and any linked purchase. This
              can&apos;t be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="text-sm px-3 py-1.5 rounded border border-black/10"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                disabled={deleting}
                className="text-sm px-3 py-1.5 rounded bg-red-600 text-white disabled:opacity-60"
              >
                {deleting ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function daysAgo(dateStr: string): string {
  const days = Math.floor((Date.now() - new Date(dateStr).getTime()) / (1000 * 60 * 60 * 24));
  if (days <= 0) return "today";
  if (days === 1) return "1 day ago";
  return `${days} days ago`;
}

function FunnelChart({ totalSignups, totalPurchases }: { totalSignups: number; totalPurchases: number }) {
  const maxVal = Math.max(totalSignups, 1);
  const signupPct = 100;
  const purchasePct = Math.round((totalPurchases / maxVal) * 100);

  return (
    <div className="bg-white/80 rounded-2xl border border-black/5 p-5">
      <p className="text-xs uppercase tracking-wide text-black/40 mb-4">Conversion funnel</p>
      <div className="space-y-3">
        <FunnelBar label="Signups" value={totalSignups} pct={signupPct} color="var(--lagoon)" />
        <FunnelBar label="Purchases" value={totalPurchases} pct={purchasePct} color="var(--clay)" />
      </div>
    </div>
  );
}

function FunnelBar({ label, value, pct, color }: { label: string; value: number; pct: number; color: string }) {
  return (
    <div>
      <div className="flex justify-between text-xs text-black/50 mb-1">
        <span>{label}</span>
        <span>{value}</span>
      </div>
      <div className="h-6 rounded-full bg-black/5 overflow-hidden">
        <div
          className="h-full rounded-full transition-all"
          style={{ width: `${Math.max(pct, 3)}%`, background: color }}
        />
      </div>
    </div>
  );
}

function DownloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v12" />
      <path d="M7 10l5 5 5-5" />
      <path d="M4 19h16" />
    </svg>
  );
}

/**
 * One table cell that becomes one labelled line of a card on a phone.
 *
 * The header row is hidden below md, so each cell carries its own label there
 * — without it a stacked card is a column of values with nothing saying which
 * is the lead score and which is the date. Above md the label disappears and
 * this is an ordinary <td>.
 */
function Cell({
  label,
  className = "",
  children,
}: {
  label?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <td className={`block px-3 py-1.5 md:table-cell md:px-2.5 md:py-3 ${className}`}>
      {label && (
        <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-black/35 md:hidden">
          {label}
        </span>
      )}
      {children}
    </td>
  );
}

function Counter({
  label,
  value,
  accent = "lagoon",
}: {
  label: string;
  value: string | number;
  accent?: "lagoon" | "clay";
}) {
  return (
    <div className="bg-white/80 rounded-2xl border border-black/5 p-5">
      <p className="text-xs uppercase tracking-wide text-black/40">{label}</p>
      <p
        className="font-display text-3xl font-semibold mt-1"
        style={{ color: accent === "clay" ? "var(--clay)" : "var(--lagoon-dark)" }}
      >
        {value}
      </p>
    </div>
  );
}

const CONSENT_SOURCE_LABEL: Record<string, string> = {
  web_form: "Website",
  walk_in_sale: "Counter sale",
  paper_form: "Paper form",
  whatsapp: "WhatsApp",
};

/**
 * Whether this customer agreed to offers on WhatsApp. This only displays it: a
 * yes is recorded where it was given (the signed form, the sale, the sign-up
 * page), from the Edit row, or on the Offers permission page — all through the
 * same routes, so each carries its source and date.
 *
 * Three states, not two. A withdrawal sets consent back to false but leaves the
 * date and source of the original yes, so "never agreed" and "agreed, then
 * asked us to stop" are told apart: the second must not be contacted and must
 * not read like a customer we simply have not asked yet.
 */
function ConsentBadge({ signup }: { signup: Signup }) {
  const at = signup.marketing_consent_at ? new Date(signup.marketing_consent_at).toLocaleDateString() : null;
  const via = signup.marketing_consent_source ? (CONSENT_SOURCE_LABEL[signup.marketing_consent_source] ?? signup.marketing_consent_source) : null;
  const detail = [via, at].filter(Boolean).join(" · ");

  if (signup.marketing_consent === true) {
    return (
      <div className="space-y-0.5">
        <span className="inline-block text-xs font-medium px-2 py-0.5 rounded-full bg-green-100 text-green-800">
          Agreed
        </span>
        {detail && <div className="text-[11px] text-black/45">{detail}</div>}
      </div>
    );
  }
  if (signup.marketing_consent_at) {
    return (
      <div className="space-y-0.5">
        <span className="inline-block text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
          Stopped
        </span>
        <div className="text-[11px] text-black/45">Do not send offers{at ? ` · agreed ${at}` : ""}</div>
      </div>
    );
  }
  return (
    <div className="space-y-0.5">
      <span className="inline-block text-xs font-medium px-2 py-0.5 rounded-full bg-black/5 text-black/55">
        Not agreed
      </span>
      <div className="text-[11px]">
        <a href="/dashboard/consent" className="text-black/45 underline underline-offset-2 hover:text-black/70">
          Record
        </a>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const converted = status === "converted";
  return (
    <span
      className="inline-block text-xs font-medium px-2 py-0.5 rounded-full"
      style={
        converted
          ? { background: "rgba(46,125,123,0.12)", color: "var(--lagoon-dark)" }
          : { background: "rgba(0,0,0,0.06)", color: "rgba(0,0,0,0.6)" }
      }
    >
      {converted ? "Converted" : "Signed up"}
    </span>
  );
}

// Sprint 5: colour-coded lead score. Hot (>=70) / Warm (40-69) / Cool (<40).
function ScoreBadge({ score }: { score: number | null }) {
  if (score === null || score === undefined) {
    return <span className="text-black/40 text-xs">Not scored</span>;
  }
  let bg = "rgba(0,0,0,0.06)";
  let color = "rgba(0,0,0,0.6)";
  let tier = "Cool";
  if (score >= 70) {
    bg = "rgba(193,102,72,0.15)";
    color = "var(--clay)";
    tier = "Hot";
  } else if (score >= 40) {
    bg = "rgba(46,125,123,0.12)";
    color = "var(--lagoon-dark)";
    tier = "Warm";
  }
  return (
    <span
      className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full"
      style={{ background: bg, color }}
      title={`${tier} lead`}
    >
      {score}
      <span className="font-normal opacity-70">{tier}</span>
    </span>
  );
}

function ReviewBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; className: string }> = {
    approved: { label: "Approved", className: "bg-green-100 text-green-800" },
    flagged: { label: "Flagged", className: "bg-amber-100 text-amber-800" },
    unreviewed: { label: "Unreviewed", className: "bg-black/5 text-black/50" },
  };
  const v = map[status] ?? map.unreviewed;
  return (
    <span className={`inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-full ${v.className}`}>
      {v.label}
    </span>
  );
}
