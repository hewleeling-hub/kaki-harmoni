import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth";
import { extractIntakeForm, extractionAvailable } from "@/lib/intake-extract";
import { INTAKE_SCAN_MAX_BYTES } from "@/config/intake";

/**
 * Read a photographed form and hand the fields back as a suggestion.
 *
 * Saves nothing. The response goes into the boxes on screen for a member of
 * staff to check, and only their Save writes anything down. That separation is
 * the whole safety story: an AI misreading "Diabetes" is a UI correction, not a
 * false health record on a guest.
 *
 * Staff-only, like everything under /api/intake.
 */

/** PDFs are accepted as scans but not read here — this path is images only. */
const READABLE = ["image/jpeg", "image/png", "image/webp"] as const;

export async function POST(request: NextRequest) {
  const user = await requireStaff();
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });

  if (!extractionAvailable()) {
    // Said out loud: this refusal used to be silent, which made "the reader
    // does nothing" indistinguishable from "the reader was never asked".
    console.warn("intake extract: refused — ANTHROPIC_API_KEY is not set in this deployment");
    return NextResponse.json(
      { error: "Reading forms automatically isn't switched on. Key it in by hand." },
      { status: 503 },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const file = form.get("scan");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "No photo to read." }, { status: 400 });
  }

  if (!(READABLE as readonly string[]).includes(file.type)) {
    return NextResponse.json(
      { error: "Only a photo can be read automatically — a PDF has to be keyed in." },
      { status: 400 },
    );
  }

  if (file.size > INTAKE_SCAN_MAX_BYTES) {
    return NextResponse.json({ error: "That photo is too large to read." }, { status: 400 });
  }

  // Type and size only — never the image or anything read from it.
  console.info(`intake extract: reading a ${file.type} of ${Math.round(file.size / 1024)} KB`);

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const fields = await extractIntakeForm(buffer, file.type as (typeof READABLE)[number]);
    console.info("intake extract: read ok");
    return NextResponse.json({ fields });
  } catch (error) {
    // Deliberately not echoed to the browser: an upstream error can carry
    // request detail, and this route's inputs are somebody's health form.
    console.error("intake extraction failed:", error instanceof Error ? error.message : error);
    /* Say WHICH kind of failure it was. "Could not read that photo" for every
       cause had staff re-taking good photos when the real problem was the
       reader's own access key — and a key problem is the owner's to fix, not
       something another photo will cure. The message names the cause, never the
       provider's response text. */
    const status = (error as { status?: number } | null)?.status;
    const detail = error instanceof Error ? error.message : "";
    let message = "Could not read that photo. Key the form in by hand.";
    if (status === 401 || status === 403) {
      message =
        "The photo reader isn't connected right now — its access key was rejected, so another photo won't help. Key the form in by hand, and ask the owner to renew the key.";
    } else if (status === 402 || /credit balance|billing/i.test(detail)) {
      message =
        "The photo reader has run out of credit. Key the form in by hand, and ask the owner to top up the Anthropic account.";
    } else if (status === 429 || status === 529) {
      message = "The photo reader is busy. Wait a minute and try again, or key the form in by hand.";
    }
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
