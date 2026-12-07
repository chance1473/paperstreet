import { recordJourneyError } from "@/lib/errors";
import { browserErrorSchema } from "@/lib/validation";
import { overLimit } from "@/lib/rate-limit";

const browserReports = { name: "browser-error", max: 20, windowMs: 60_000 };

export async function POST(request: Request) {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") {
    return Response.json({ ok: false }, { status: 403 });
  }

  // A shared quota also applies to callers that spoof their address or omit
  // browser headers, so the limit is checked before anything is logged.
  if (overLimit(browserReports, "all")) {
    return Response.json({ ok: false }, { status: 429 });
  }

  // The body is read once and schema-checked. A missing or invalid body keeps
  // the fixed fallback message; a valid one records the real browser error.
  let message = "Page render failed";
  try {
    const parsed = browserErrorSchema.safeParse(await request.json());
    if (parsed.success) {
      message = parsed.data.digest
        ? `${parsed.data.message} (digest: ${parsed.data.digest})`
        : parsed.data.message;
    }
  } catch {
    // No parseable body: keep the fallback message.
  }
  recordJourneyError("page", new Error(message));
  return Response.json({ ok: true });
}
