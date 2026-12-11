import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadVoucherCustomers } from "@/lib/voucher-customers";
import { allVoucherOffers, currentOrLatestVoucherOffer, PREPAID_SOAK } from "@/config/promotions";
import VouchersClient from "./vouchers-client";

// Every role: whoever receives the WhatsApp payment screenshot is the one
// who marks the voucher paid, and that is usually the person on the floor.
export default async function VouchersPage() {
  const profile = await getProfile();
  if (!profile) redirect("/login");

  // For picking an existing customer on the walk-in form. Read on the server with
  // the service-role client: the tables are not readable from the browser.
  const offer = currentOrLatestVoucherOffer();
  const admin = createAdminClient();
  const customers = await loadVoucherCustomers(admin, offer.id);

  // What the walk-in form can sell. Each promo carries its own dates and limit,
  // so the form can explain them; the normal prepaid soak is priced from the
  // catalogue row like everything else.
  const promos = allVoucherOffers().map((o) => ({
    id: o.id,
    title: o.title,
    price: o.price,
    priceNumber: Number(o.price.replace(/[^0-9.]/g, "")),
    maxQuantity: o.maxPerPerson,
    unlimited: !!o.unlimited,
    redeemByLabel: o.redeemByLabel,
    window: `${o.sellFrom.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Asia/Kuala_Lumpur" })} to ${o.sellUntilLabel}`,
    isCurrent: o.id === offer.id,
  }));
  const { data: prepaid } = await admin.from("products").select("price_myr").eq("id", PREPAID_SOAK.productId).maybeSingle();
  const normal = { price: Number(prepaid?.price_myr ?? 30), maxQuantity: PREPAID_SOAK.maxPerOrder };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-semibold" style={{ color: "var(--lagoon-dark)" }}>
          Vouchers
        </h1>
        <p className="text-black/60 mt-1">
          Vouchers claimed on the site, and prepaid soaks recorded at the counter. Mark one paid when the payment screenshot arrives.
        </p>
      </div>
      <VouchersClient customers={customers} promos={promos} normal={normal} />
    </div>
  );
}
