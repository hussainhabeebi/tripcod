// Voucher / invoice / itinerary served from tripcod.com, so the holidays service
// worker can keep an offline copy. The booking access token (?t=) is required by the API.
import { API } from "../../../../lib";

const KINDS = new Set(["voucher", "invoice", "itinerary"]);

export async function GET(req: Request, { params }: { params: Promise<{ reference: string; kind: string }> }) {
  const { reference, kind } = await params;
  const t = new URL(req.url).searchParams.get("t") ?? "";
  if (!KINDS.has(kind) || !/^[A-Za-z0-9-]{4,40}$/.test(reference) || t.length < 20 || t.length > 100) {
    return new Response("Document not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const res = await fetch(`${API}/api/packages/ops/docs/${encodeURIComponent(reference)}/${kind}?t=${encodeURIComponent(t)}`, {
    headers: { "x-tenant-slug": "tripcod" }, cache: "no-store",
  });
  const body = await res.text();
  if (!res.ok) {
    let message = "This document is not available yet.";
    try { message = (JSON.parse(body) as { error?: string }).error ?? message; } catch {}
    return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Document</title><body style="font-family:system-ui;padding:32px;max-width:560px;margin:auto"><h1 style="font-size:20px">${message.replace(/[<>&]/g, "")}</h1><p><a href="/holidays/booking/${encodeURIComponent(reference)}">Back to your booking</a></p></body>`,
      { status: res.status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }
  return new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer" } });
}
