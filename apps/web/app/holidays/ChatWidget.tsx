"use client";

import { useEffect, useRef, useState } from "react";
import Turnstile, { turnstileEnabled } from "./Turnstile";
import {
  HolidayApiError, formatMoney, holidayApi, imageUrl, langDir, readPackageCurrency, sessionId, withLang,
  type Lang, type PackageSummary,
} from "./lib";

type Msg = { role: "user" | "assistant"; content: string };
type Action = { type: "OPEN_PACKAGE"; slug: string } | { type: "QUOTE"; slug: string } | { type: "ENQUIRE" };
interface ChatReply { reply: string; suggestions: PackageSummary[]; actions: Action[]; ai: boolean; refused?: boolean }
interface Turn extends Msg { suggestions?: PackageSummary[]; actions?: Action[] }

const STORE = "tripcod_hol_chat";
const GREETING: Record<string, string> = {
  en: "Hi! Tell me what kind of trip you have in mind: where, when, who is travelling and your budget. I'll suggest holidays that fit.",
  ar: "مرحبًا! أخبرني بنوع الرحلة التي تفكر فيها: الوجهة والموعد وعدد المسافرين والميزانية، وسأقترح عليك عطلات مناسبة.",
};
const STARTERS = ["Family trip in December under ₹1.5L", "Honeymoon with beaches, 5 nights", "Is the visa included?", "Best trips from Dubai this month"];

export default function ChatWidget({ packageSlug, lang }: { packageSlug: string | null; lang: Lang }) {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [token, setToken] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try { const raw = sessionStorage.getItem(STORE); if (raw) setTurns(JSON.parse(raw) as Turn[]); } catch {}
  }, []);
  useEffect(() => { try { sessionStorage.setItem(STORE, JSON.stringify(turns.slice(-30))); } catch {} }, [turns]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" }); }, [turns, busy]);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  function close() { setOpen(false); requestAnimationFrame(() => opener.current?.focus()); }

  const firstMessage = !turns.some((t) => t.role === "user");
  const needsCheck = turnstileEnabled && firstMessage && !token;

  async function send(content: string) {
    const msg = content.trim();
    if (!msg || busy || needsCheck) return;
    const history: Turn[] = [...turns, { role: "user", content: msg }];
    setTurns(history); setText(""); setBusy(true); setError("");
    try {
      const res = await holidayApi<ChatReply>("/ai/chat", {
        method: "POST",
        body: JSON.stringify({
          messages: history.slice(-20).map(({ role, content: c }) => ({ role, content: c.slice(0, 2000) })),
          packageSlug, sessionId: sessionId(), currency: readPackageCurrency(), lang,
          ...(firstMessage && token ? { turnstileToken: token } : {}),
        }),
      });
      setTurns([...history, { role: "assistant", content: res.reply, suggestions: res.suggestions?.slice(0, 3), actions: res.refused ? [] : res.actions }]);
    } catch (e) {
      setTurns(turns);
      setText(msg);
      setError(e instanceof HolidayApiError && e.status === 429
        ? "You've sent a lot of messages. Please try again in a little while, or send us an enquiry."
        : e instanceof Error ? e.message : "The trip planner is not available right now.");
      if (firstMessage) setToken("");
    } finally { setBusy(false); }
  }

  const dir = langDir(lang);
  return (
    <>
      {!open && (
        <button ref={opener} type="button" className="hol-chat-fab" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 21l1.9-5.4A8 8 0 1 1 21 12Z" /><path d="M8.5 11h.01M12 11h.01M15.5 11h.01" /></svg>
          <span>Plan my trip</span>
        </button>
      )}
      {open && (
        <div className="hol-chat" role="dialog" aria-modal="false" aria-labelledby="hol-chat-title" dir={dir}>
          <header className="hol-chat-head">
            <div>
              <strong id="hol-chat-title">Trip planner</strong>
              <small>AI assistant · answers can be wrong; prices are confirmed at checkout</small>
            </div>
            {turns.length > 0 && <button type="button" className="hol-link-btn" onClick={() => { setTurns([]); setToken(""); }}>New chat</button>}
            <button type="button" className="hol-chat-close" onClick={close} aria-label="Close trip planner">×</button>
          </header>

          <div className="hol-chat-log" ref={log} role="log" aria-live="polite" aria-relevant="additions">
            <div className="hol-chat-msg is-bot"><p>{GREETING[lang] ?? GREETING.en}</p></div>
            {turns.map((t, i) => (
              <div key={i} className={`hol-chat-msg ${t.role === "user" ? "is-user" : "is-bot"}`}>
                {t.content.split(/\n{2,}/).map((p, j) => <p key={j}>{p}</p>)}
                {t.suggestions && t.suggestions.length > 0 && (
                  <div className="hol-chat-cards">
                    {t.suggestions.map((s) => (
                      <a key={s.id} href={withLang(`/holidays/${s.slug}`, lang)} className="hol-chat-card">
                        {s.heroImage && (/* eslint-disable-next-line @next/next/no-img-element */ <img src={imageUrl(s.heroImage, 160)} alt="" width={64} height={64} loading="lazy" />)}
                        <span><strong>{s.title}</strong><small>{s.nights}N · {s.fromPrice != null ? `from ${formatMoney(s.fromPrice, s.currency, true)}` : "Quote on request"}</small></span>
                      </a>
                    ))}
                  </div>
                )}
                {t.actions && t.actions.length > 0 && (
                  <div className="hol-chat-actions">
                    {t.actions.map((a, j) => a.type === "ENQUIRE"
                      ? <a key={j} className="hol-chip" href={withLang("/holidays#enquire", lang)} onClick={close}>Send an enquiry</a>
                      : a.type === "QUOTE"
                        ? <a key={j} className="hol-chip" href={withLang(`/holidays/${a.slug}/book`, lang)}>Get a price</a>
                        : <a key={j} className="hol-chip" href={withLang(`/holidays/${a.slug}`, lang)}>Open package</a>)}
                  </div>
                )}
              </div>
            ))}
            {busy && <div className="hol-chat-msg is-bot"><p className="hol-chat-typing" aria-label="Assistant is typing"><span /><span /><span /></p></div>}
          </div>

          {firstMessage && !busy && (
            <div className="hol-chat-starters" aria-label="Example questions">
              {STARTERS.map((s) => <button key={s} type="button" className="hol-chip" onClick={() => send(s)} disabled={needsCheck}>{s}</button>)}
            </div>
          )}
          {firstMessage && <Turnstile onToken={setToken} action="chat" />}
          {error && <div className="hol-alert" role="alert">{error}</div>}

          <form className="hol-chat-input" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
            <label htmlFor="hol-chat-text" className="sr-only">Your message</label>
            <textarea id="hol-chat-text" ref={input} rows={1} value={text} maxLength={2000} placeholder="Ask about destinations, dates, visas…"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(text); } }} />
            <button type="submit" className="tc-btn tc-btn-amber" disabled={busy || !text.trim() || needsCheck}>Send</button>
          </form>
          <p className="hol-chat-foot">Don&apos;t share passport or card details here. <a href="/privacy">Privacy</a></p>
        </div>
      )}
    </>
  );
}
