"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ui } from "../../../../lib/ui";
import { CURRENCIES, Field, Notice, ROOM_TYPES, danger, fmtDate, fmtMoney, grid, label, pkgApi, small, textarea } from "../../../../lib/packages";

type Cur = (typeof CURRENCIES)[number];
interface PkgRow { id: string; title: string; status: string; type: string }
interface Room { roomType: "SINGLE" | "TWIN" | "TRIPLE"; adults: number; childrenWithBed: number; childrenNoBed: number; infants: number }
interface Detail {
  package: { id: string; title: string; type: string; taxPercent: string; allowDeposit: boolean; baseCurrency: Cur };
  departures: { id: string; startDate: string; endDate: string; seatsLeft: number; status: string; priceAdjustmentPercent: string }[];
  prices: { currency: Cur; roomType: string; adultPrice: string; childWithBedPrice: string; childNoBedPrice: string; infantPrice: string }[];
  addons: { id: string; name: string; pricing: string; prices: Partial<Record<Cur, number>>; isActive: boolean }[];
}
const BEDS: Record<Room["roomType"], number> = { SINGLE: 1, TWIN: 2, TRIPLE: 3 };

export default function OfflinePackageBookingPage() {
  const router = useRouter();
  const [packages, setPackages] = useState<PkgRow[]>([]);
  const [packageId, setPackageId] = useState("");
  const [d, setD] = useState<Detail | null>(null);
  const [currency, setCurrency] = useState<Cur>("INR");
  const [departureId, setDepartureId] = useState("");
  const [travelDate, setTravelDate] = useState("");
  const [rooms, setRooms] = useState<Room[]>([{ roomType: "TWIN", adults: 2, childrenWithBed: 0, childrenNoBed: 0, infants: 0 }]);
  const [addonIds, setAddonIds] = useState<string[]>([]);
  const [plan, setPlan] = useState<"FULL" | "DEPOSIT">("FULL");
  const [contact, setContact] = useState({ name: "", email: "", phone: "" });
  const [special, setSpecial] = useState("");
  const [notes, setNotes] = useState("");
  const [paid, setPaid] = useState({ amount: "", note: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    pkgApi<{ packages: PkgRow[] }>("/api/admin/packages").then((r) => setPackages(r.packages.filter((p) => p.status !== "ARCHIVED" && p.type !== "CUSTOM_QUOTE"))).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    setD(null); setDepartureId(""); setAddonIds([]);
    if (!packageId) return;
    pkgApi<Detail>(`/api/admin/packages/${packageId}`).then((x) => {
      setD(x);
      const curs = [...new Set(x.prices.map((p) => p.currency))];
      setCurrency(curs.includes(x.package.baseCurrency) ? x.package.baseCurrency : curs[0] ?? "INR");
    }).catch((e) => setError(e.message));
  }, [packageId]);

  const today = new Date().toISOString().slice(0, 10);
  const currencies = d ? [...new Set(d.prices.map((p) => p.currency))] : [];
  const departures = d ? d.departures.filter((x) => x.startDate >= today && x.status === "OPEN") : [];

  // Exact server price (same rules as the website), refreshed after a short pause.
  const [quote, setQuote] = useState<{ total: number; dueNow: number; paymentPlan: string } | null>(null);
  const [quoteError, setQuoteError] = useState("");
  useEffect(() => {
    setQuote(null); setQuoteError("");
    if (!d || (d.package.type === "FIXED_DEPARTURE" ? !departureId : !travelDate)) return;
    const t = setTimeout(() => {
      pkgApi<{ total: number; dueNow: number; paymentPlan: string }>("/api/admin/package-bookings/quote", { method: "POST", body: {
        packageId, currency, rooms, paymentPlan: plan, addons: addonIds.map((addonId) => ({ addonId })),
        ...(d.package.type === "FIXED_DEPARTURE" ? { departureId } : { travelDate }),
      } }).then(setQuote).catch((e) => setQuoteError(e.message));
    }, 400);
    return () => clearTimeout(t);
  }, [d, packageId, rooms, currency, departureId, travelDate, addonIds, plan]);

  const roomProblem = rooms.map((r) => r.adults < 1 ? "needs an adult" : r.adults + r.childrenWithBed !== BEDS[r.roomType] ? `needs ${BEDS[r.roomType]} in beds` : "").find(Boolean);

  async function submit() {
    if (!d) return;
    setBusy(true); setError("");
    try {
      const r = await pkgApi<{ booking: { id: string } }>("/api/admin/package-bookings/offline", { method: "POST", body: {
        packageId, currency, rooms, paymentPlan: plan,
        ...(d.package.type === "FIXED_DEPARTURE" ? { departureId } : { travelDate }),
        addons: addonIds.map((addonId) => ({ addonId })),
        contact: { name: contact.name.trim(), email: contact.email.trim(), phone: contact.phone.trim() },
        ...(special.trim() ? { specialRequests: special.trim() } : {}),
        ...(notes.trim() ? { internalNotes: notes.trim() } : {}),
        ...(Number(paid.amount) > 0 ? { payment: { amount: Number(paid.amount), ...(paid.note.trim() ? { note: paid.note.trim() } : {}) } } : {}),
      } });
      router.replace(`/package-bookings/${r.booking.id}`);
    } catch (e: any) { setError(e.message); setBusy(false); }
  }

  return (
    <div>
      <Link href="/package-bookings" style={{ color: "#94a3b8", fontSize: 13, textDecoration: "none" }}>← Package bookings</Link>
      <h1 style={{ ...ui.h1, marginTop: 8 }}>New offline booking</h1>
      <p style={ui.sub}>For phone, walk-in or WhatsApp sales. Seats are held for 24 hours until a payment is recorded or a payment link is paid.</p>
      <Notice error={error} />

      <div style={ui.card}>
        <h2 style={ui.h2}>1. Package and date</h2>
        <div style={grid(220)}>
          <Field label="Package">
            <select style={ui.input} value={packageId} onChange={(e) => setPackageId(e.target.value)}>
              <option value="">Choose…</option>
              {packages.map((p) => <option key={p.id} value={p.id}>{p.title}{p.status !== "PUBLISHED" ? ` (${p.status.toLowerCase()})` : ""}</option>)}
            </select>
          </Field>
          {d && <Field label="Currency">
            <select style={ui.input} value={currency} onChange={(e) => setCurrency(e.target.value as Cur)}>{currencies.map((c) => <option key={c}>{c}</option>)}</select>
          </Field>}
          {d && d.package.type === "FIXED_DEPARTURE" && <Field label="Departure">
            <select style={ui.input} value={departureId} onChange={(e) => setDepartureId(e.target.value)}>
              <option value="">Choose…</option>
              {departures.map((x) => <option key={x.id} value={x.id} disabled={x.seatsLeft <= 0}>{fmtDate(x.startDate)} – {fmtDate(x.endDate)} · {x.seatsLeft} left{Number(x.priceAdjustmentPercent) ? ` · ${Number(x.priceAdjustmentPercent) > 0 ? "+" : ""}${Number(x.priceAdjustmentPercent)}%` : ""}</option>)}
            </select>
          </Field>}
          {d && d.package.type === "FLEXIBLE" && <Field label="Travel date"><input type="date" min={today} style={ui.input} value={travelDate} onChange={(e) => setTravelDate(e.target.value)} /></Field>}
        </div>
        {d && !currencies.length && <p style={{ ...ui.muted, color: "#fca5a5", marginTop: 8 }}>This package has no prices yet.</p>}
      </div>

      {d && <>
        <div style={ui.card}>
          <h2 style={ui.h2}>2. Rooms and travellers</h2>
          {rooms.map((r, i) => {
            const upd = (p: Partial<Room>) => setRooms((all) => all.map((x, j) => j === i ? { ...x, ...p } : x));
            const numSel = (f: keyof Room, max: number, min = 0) => (
              <select style={ui.input} value={r[f] as number} onChange={(e) => upd({ [f]: Number(e.target.value) } as Partial<Room>)}>
                {Array.from({ length: max - min + 1 }, (_, k) => k + min).map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            );
            return (
              <div key={i} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 8 }}>
                <Field label={`Room ${i + 1}`}><select style={ui.input} value={r.roomType} onChange={(e) => upd({ roomType: e.target.value as Room["roomType"] })}>{ROOM_TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>
                <Field label="Adults">{numSel("adults", 3, 1)}</Field>
                <Field label="Child w/ bed">{numSel("childrenWithBed", 2)}</Field>
                <Field label="Child no bed">{numSel("childrenNoBed", 2)}</Field>
                <Field label="Infants">{numSel("infants", 2)}</Field>
                {rooms.length > 1 && <button style={{ ...danger, ...small }} onClick={() => setRooms((all) => all.filter((_, j) => j !== i))}>Remove</button>}
              </div>
            );
          })}
          {roomProblem && <p style={{ color: "#fbbf24", fontSize: 12 }}>A room {roomProblem} (adults + children with bed: single 1, twin 2, triple 3).</p>}
          <button style={ui.ghost} onClick={() => setRooms((all) => [...all, { roomType: "TWIN", adults: 2, childrenWithBed: 0, childrenNoBed: 0, infants: 0 }])}>+ Add room</button>

          {d.addons.filter((a) => a.isActive).length > 0 && <>
            <h2 style={{ ...ui.h2, marginTop: 16 }}>Add-ons</h2>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {d.addons.filter((a) => a.isActive).map((a) => (
                <label key={a.id} style={{ display: "flex", gap: 8, color: "#e2e8f0", fontSize: 13 }}>
                  <input type="checkbox" checked={addonIds.includes(a.id)} disabled={a.prices[currency] == null}
                    onChange={(e) => setAddonIds(e.target.checked ? [...addonIds, a.id] : addonIds.filter((x) => x !== a.id))} />
                  {a.name} — {a.prices[currency] != null ? `${fmtMoney(a.prices[currency]!, currency)} ${a.pricing === "PER_PERSON" ? "per traveller" : "per booking"}` : `not priced in ${currency}`}
                </label>
              ))}
            </div>
          </>}
          {d.package.allowDeposit && <div style={{ marginTop: 14, display: "flex", gap: 6 }}>
            <button style={ui.chip(plan === "FULL")} onClick={() => setPlan("FULL")}>Full payment</button>
            <button style={ui.chip(plan === "DEPOSIT")} onClick={() => setPlan("DEPOSIT")}>Deposit</button>
          </div>}
          {quote && <p style={{ ...ui.text, marginTop: 14 }}>Total: <strong>{fmtMoney(quote.total, currency)}</strong>{quote.paymentPlan === "DEPOSIT" && <> · due now <strong>{fmtMoney(quote.dueNow, currency)}</strong></>}</p>}
          {quoteError && <p style={{ ...ui.muted, marginTop: 14, color: "#fca5a5" }}>{quoteError}</p>}
        </div>

        <div style={ui.card}>
          <h2 style={ui.h2}>3. Customer</h2>
          <div style={grid(220)}>
            <Field label="Lead name"><input style={ui.input} value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} /></Field>
            <Field label="Email"><input type="email" style={ui.input} value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} /></Field>
            <Field label="Phone"><input style={ui.input} value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} placeholder="+971…" /></Field>
          </div>
          <div style={{ ...grid(280), marginTop: 10 }}>
            <Field label="Special requests"><textarea style={textarea} value={special} onChange={(e) => setSpecial(e.target.value)} /></Field>
            <Field label="Internal notes"><textarea style={textarea} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          </div>
          <p style={{ ...ui.muted, marginTop: 8 }}>Traveller names and passports can be added on the booking page afterwards.</p>
        </div>

        <div style={ui.card}>
          <h2 style={ui.h2}>4. Payment already received (optional)</h2>
          <div style={grid(220)}>
            <Field label={`Amount (${currency})`}><input type="number" min={0} step="0.01" style={ui.input} value={paid.amount} onChange={(e) => setPaid({ ...paid, amount: e.target.value })} /></Field>
            <Field label="Note"><input style={ui.input} value={paid.note} onChange={(e) => setPaid({ ...paid, note: e.target.value })} placeholder="Cash, bank transfer ref…" /></Field>
          </div>
          <p style={{ ...ui.muted, marginTop: 8 }}>Leave empty to send the customer a payment link from the booking page.</p>
        </div>

        <button style={{ ...ui.btn, background: "#FFB005", color: "#1e293b", opacity: busy ? 0.6 : 1 }}
          disabled={busy || !!roomProblem || !contact.name.trim() || !contact.email.trim() || !contact.phone.trim() || (d.package.type === "FIXED_DEPARTURE" ? !departureId : !travelDate)}
          onClick={submit}>{busy ? "Creating…" : "Create booking"}</button>
      </>}
    </div>
  );
}
