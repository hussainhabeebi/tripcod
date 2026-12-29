"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export default function Gallery({ images, title, transitionName }: { images: string[]; title: string; transitionName: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);

  const open = (i: number) => { setIndex(i); dialog.current?.showModal(); };
  const step = useCallback((d: number) => setIndex((i) => (i + d + images.length) % images.length), [images.length]);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "ArrowRight") step(1); if (e.key === "ArrowLeft") step(-1); };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, [step]);

  if (!images.length) return <div className="hol-gallery hol-gallery-empty" aria-hidden="true" />;
  const shown = images.slice(0, 5);

  return (
    <>
      <div className={`hol-gallery hol-gallery-${shown.length}`}>
        {shown.map((src, i) => (
          <button key={src + i} type="button" className="hol-gallery-item" onClick={() => open(i)} aria-label={`Open photo ${i + 1} of ${images.length}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={i === 0 ? title : ""} loading={i === 0 ? "eager" : "lazy"} fetchPriority={i === 0 ? "high" : undefined} decoding="async"
              style={i === 0 ? ({ viewTransitionName: transitionName } as React.CSSProperties) : undefined} />
            {i === shown.length - 1 && images.length > shown.length && <span className="hol-gallery-more">+{images.length - shown.length} photos</span>}
          </button>
        ))}
      </div>
      <dialog ref={dialog} className="hol-lightbox" aria-label={`${title} photos`} onClick={(e) => { if (e.target === dialog.current) dialog.current?.close(); }}>
        <div className="hol-lightbox-inner">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={images[index]} alt={`${title}, photo ${index + 1} of ${images.length}`} />
          <p className="hol-lightbox-count" aria-live="polite">{index + 1} / {images.length}</p>
          {images.length > 1 && <>
            <button type="button" className="hol-lightbox-nav prev" onClick={() => step(-1)} aria-label="Previous photo">‹</button>
            <button type="button" className="hol-lightbox-nav next" onClick={() => step(1)} aria-label="Next photo">›</button>
          </>}
          <button type="button" className="hol-lightbox-close" onClick={() => dialog.current?.close()} aria-label="Close photos">×</button>
        </div>
      </dialog>
    </>
  );
}
