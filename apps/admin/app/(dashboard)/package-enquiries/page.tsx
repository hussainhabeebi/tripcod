"use client";
import { useEffect, useState } from "react";
import { ui } from "../../../lib/ui";
import { Badge, Notice, copy, fmtDateTime, label, pkgApi, small, textarea } from "../../../lib/packages";

interface Enquiry {
  id: string; packageId: string | null; packageTitle: string | null; packageSlug: string | null; name: string; email: string; phone: string;
  travelMonth: string | null; adults: number; children: number; budget: string | null; message: string | null; source: string;
  status: string; assignedToName: string | null; notes: string | null; createdAt: string;
  aiScore: number | null; aiBudgetBand: string | null; aiSummary: string | null; aiReplyDraft: string | null; aiTags: string[] | null;
}
const scoreColor = (n: number) => (n >= 70 ? "#4ade80" : n >= 40 ? "#fbbf24" : "#94a3b8");
const TONES = ["friendly", "formal", "short", "luxury"];
const STATUSES = ["NEW", "CONTACTED", "QUOTED", "WON", "LOST"];

export default function PackageEnquiriesPage() {
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<Enquiry[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [sort, setSort] = useState<"newest" | "score">("newest");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [tone, setTone] = useState<Record<string, string>>({});
  const [aiBusy, setAiBusy] = useState<string>("");

  async function load(st = status) {
    setLoading(true); setError("");
    try {
      const d = await pkgApi<{ enquiries: Enquiry[] }>(`/api/admin/package-enquiries${st ? `?status=${st}` : ""}`);
      setRows(d.enquiries); setNotes(Object.fromEntries(d.enquiries.map((e) => [e.id, e.notes ?? ""])));
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function ai(id: string, kind: "triage" | "reply") {
    setAiBusy(`${kind}:${id}`); setError(""); setOk("");
    try {
      if (kind === "triage") {
        const r = await pkgApi<{ enquiry: Partial<Enquiry> & { id: string } }>(`/api/admin/package-ai/enquiries/${id}/triage`, { method: "POST" });
        setRows((all) => all.map((e) => e.id === id ? { ...e, ...r.enquiry } : e)); setOk("AI triage updated");
      } else {
        const r = await pkgApi<{ id: string; aiReplyDraft: string }>("/api/admin/package-ai/reply-draft", { method: "POST", body: { enquiryId: id, tone: tone[id] || "friendly" } });
        setRows((all) => all.map((e) => e.id === id ? { ...e, aiReplyDraft: r.aiReplyDraft } : e)); setOpen((o) => ({ ...o, [id]: true })); setOk("New reply draft ready");
      }
    } catch (e: any) { setError(e.message); } finally { setAiBusy(""); }
  }
  const shown = sort === "score" ? [...rows].sort((a, b) => (b.aiScore ?? -1) - (a.aiScore ?? -1)) : rows;

  async function patch(id: string, body: Record<string, unknown>, done: string) {
    setError(""); setOk("");
    try { await pkgApi(`/api/admin/package-enquiries/${id}`, { method: "PATCH", body }); setOk(done); await load(); } catch (e: any) { setError(e.message); }
  }

  return (
    <div>
      <h1 style={ui.h1}>Package enquiries</h1>
      <p style={ui.sub}>Quote requests and questions from the website, agencies and the partner API.</p>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {["", ...STATUSES].map((s) => <button key={s} style={ui.chip(status === s)} onClick={() => { setStatus(s); void load(s); }}>{s ? label(s) : "All"}</button>)}
        <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          <button style={ui.chip(sort === "newest")} onClick={() => setSort("newest")}>Newest</button>
          <button style={ui.chip(sort === "score")} onClick={() => setSort("score")}>✨ Best leads first</button>
        </span>
      </div>
      <Notice error={error} ok={ok} />
      {loading ? <p style={ui.muted}>Loading…</p> : !rows.length ? <div style={ui.card}><p style={ui.muted}>No enquiries.</p></div> : shown.map((e) => (
        <div key={e.id} style={ui.card}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <strong style={{ color: "#f1f5f9" }}>{e.name}</strong><Badge value={e.status} />
                {e.aiScore != null && <span title="AI lead score (0–100)" style={{ fontWeight: 800, fontSize: 12, color: scoreColor(e.aiScore), border: `1px solid ${scoreColor(e.aiScore)}66`, borderRadius: 999, padding: "1px 8px" }}>★ {e.aiScore}</span>}
                {e.aiBudgetBand && <Badge value="QUOTED" text={`Budget: ${label(e.aiBudgetBand)}`} />}
                {(e.aiTags ?? []).map((t) => <span key={t} style={{ fontSize: 11, color: "#c4b5fd", border: "1px solid #4c1d95", borderRadius: 999, padding: "1px 7px" }}>{t}</span>)}
                <span style={ui.muted}>{label(e.source)} · {fmtDateTime(e.createdAt)}</span>
              </div>
              <div style={{ ...ui.text, marginTop: 4 }}>
                <a href={`mailto:${e.email}`} style={{ color: "#93c5fd" }}>{e.email}</a> · <a href={`tel:${e.phone}`} style={{ color: "#93c5fd" }}>{e.phone}</a>
                {" · "}<a href={`https://wa.me/${e.phone.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer" style={{ color: "#86efac" }}>WhatsApp</a>
              </div>
              <div style={{ ...ui.muted, marginTop: 4 }}>
                {e.packageTitle ? <>Package: <span style={{ color: "#e2e8f0" }}>{e.packageTitle}</span> · </> : "General enquiry · "}
                {e.adults} adult{e.adults === 1 ? "" : "s"}{e.children ? `, ${e.children} child${e.children === 1 ? "" : "ren"}` : ""}
                {e.travelMonth ? ` · ${e.travelMonth}` : ""}{e.budget ? ` · budget ${e.budget}` : ""}
                {e.assignedToName ? ` · assigned to ${e.assignedToName}` : ""}
              </div>
              {e.message && <p style={{ ...ui.text, marginTop: 8, whiteSpace: "pre-wrap" }}>{e.message}</p>}
              {e.aiSummary && <p style={{ ...ui.text, marginTop: 8, color: "#c4b5fd" }}>✨ {e.aiSummary}</p>}
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "flex-start", flexWrap: "wrap" }}>
              <select style={ui.input} value={e.status} onChange={(x) => patch(e.id, { status: x.target.value }, "Status updated")}>
                {STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
              </select>
              <button style={{ ...ui.ghost, ...small }} onClick={() => patch(e.id, { assignToMe: true }, "Assigned to you")}>Assign to me</button>
              <button style={{ ...ui.ghost, ...small, borderColor: "#6d28d9", color: "#c4b5fd" }} disabled={!!aiBusy} onClick={() => ai(e.id, "triage")}>{aiBusy === `triage:${e.id}` ? "…" : "✨ Run triage"}</button>
            </div>
          </div>
          <div style={{ marginTop: 10 }}>
            <button style={{ ...ui.ghost, ...small }} onClick={() => setOpen((o) => ({ ...o, [e.id]: !o[e.id] }))}>{open[e.id] ? "▾" : "▸"} AI reply draft{e.aiReplyDraft ? "" : " (none yet)"}</button>
            {open[e.id] && <div style={{ border: "1px solid #4c1d95", borderRadius: 10, padding: 10, marginTop: 8 }}>
              {e.aiReplyDraft ? <p style={{ ...ui.text, whiteSpace: "pre-wrap" }}>{e.aiReplyDraft}</p> : <p style={ui.muted}>No draft yet — generate one below.</p>}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
                {e.aiReplyDraft && <>
                  <button style={{ ...ui.ghost, ...small }} onClick={() => { copy(e.aiReplyDraft!); setOk("Reply copied"); }}>Copy</button>
                  <a style={{ ...ui.ghost, ...small, textDecoration: "none", color: "#86efac" }} target="_blank" rel="noopener noreferrer" href={`https://wa.me/${e.phone.replace(/\D/g, "")}?text=${encodeURIComponent(e.aiReplyDraft)}`}>Open in WhatsApp</a>
                  <a style={{ ...ui.ghost, ...small, textDecoration: "none" }} href={`mailto:${e.email}?subject=${encodeURIComponent(`Your holiday enquiry${e.packageTitle ? ` — ${e.packageTitle}` : ""}`)}&body=${encodeURIComponent(e.aiReplyDraft)}`}>Email</a>
                </>}
                <select style={{ ...ui.input, padding: "4px 8px" }} value={tone[e.id] ?? "friendly"} onChange={(x) => setTone({ ...tone, [e.id]: x.target.value })}>{TONES.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select>
                <button style={{ ...ui.ghost, ...small, borderColor: "#6d28d9", color: "#c4b5fd" }} disabled={!!aiBusy} onClick={() => ai(e.id, "reply")}>{aiBusy === `reply:${e.id}` ? "Writing…" : e.aiReplyDraft ? "Regenerate" : "Generate"}</button>
              </div>
              <p style={{ ...ui.muted, marginTop: 6 }}>Check prices and dates before sending — the draft only uses package information.</p>
            </div>}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
            <textarea style={{ ...textarea, minHeight: 50, flex: "1 1 260px" }} value={notes[e.id] ?? ""} placeholder="Notes (quote sent, follow-up…)"
              onChange={(x) => setNotes({ ...notes, [e.id]: x.target.value })} />
            <button style={{ ...ui.ghost, ...small }} disabled={(notes[e.id] ?? "") === (e.notes ?? "")} onClick={() => patch(e.id, { notes: (notes[e.id] ?? "").trim() || null }, "Notes saved")}>Save notes</button>
          </div>
        </div>
      ))}
    </div>
  );
}
