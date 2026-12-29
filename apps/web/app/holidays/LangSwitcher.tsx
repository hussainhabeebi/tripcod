"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { LANGS, isLang } from "./lib";

/** Language for holiday pages (?lang=). Package text is shown translated where the team has added a translation. */
export default function LangSwitcher() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const current = isLang(params.get("lang")) ? params.get("lang")! : "en";
  return (
    <label className="hol-lang">
      <span className="sr-only">Language</span>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg>
      <select value={current} aria-label="Language" onChange={(e) => {
        const p = new URLSearchParams(params.toString());
        if (e.target.value === "en") p.delete("lang"); else p.set("lang", e.target.value);
        router.push(`${pathname}${p.toString() ? `?${p}` : ""}`);
        router.refresh();
      }}>
        {LANGS.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.label}</option>)}
      </select>
    </label>
  );
}
