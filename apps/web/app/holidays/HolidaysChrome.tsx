"use client";

import { useEffect } from "react";
import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";
import ChatWidget from "./ChatWidget";
import { captureAffiliate, isLang, langDir } from "./lib";

const META_PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID ?? "";
const GA_ID = process.env.NEXT_PUBLIC_GA_ID ?? "";
// Pages that are not a single package (first path segment after /holidays/).
const NOT_A_PACKAGE = new Set(["plan", "booking", "destination"]);

/** Per-page extras for /holidays: language direction, affiliate capture, offline support, pixels and the trip-planner chat. */
export default function HolidaysChrome() {
  const pathname = usePathname();
  const params = useSearchParams();
  const lang = params.get("lang");

  useEffect(() => { captureAffiliate(window.location.search); }, [params]);

  // Arabic reads right to left; the wrapper is rendered by the server layout.
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".hol-root");
    if (!root) return;
    const l = isLang(lang) ? lang : "en";
    root.setAttribute("dir", langDir(l));
    root.setAttribute("lang", l);
  }, [lang, pathname]);

  // Offline copies of booking pages and travel documents (scope: /holidays/ only).
  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    navigator.serviceWorker.register("/holidays-sw.js", { scope: "/holidays/" }).catch(() => {});
  }, []);

  const parts = pathname.split("/").filter(Boolean); // ["holidays", slug?, sub?]
  const packageSlug = parts.length === 2 && !NOT_A_PACKAGE.has(parts[1]) ? parts[1] : null;
  const showChat = parts.length === 1 || packageSlug !== null || (parts.length === 2 && parts[1] === "plan");

  return (
    <>
      {META_PIXEL_ID && (
        <Script id="hol-meta-pixel" strategy="afterInteractive">{`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init',${JSON.stringify(META_PIXEL_ID)});fbq('track','PageView');`}</Script>
      )}
      {GA_ID && (
        <>
          <Script id="hol-ga-src" src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_ID)}`} strategy="afterInteractive" />
          <Script id="hol-ga" strategy="afterInteractive">{`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}window.gtag=gtag;gtag('js',new Date());gtag('config',${JSON.stringify(GA_ID)},{anonymize_ip:true});`}</Script>
        </>
      )}
      {showChat && <ChatWidget packageSlug={packageSlug} lang={isLang(lang) ? lang : "en"} />}
    </>
  );
}
