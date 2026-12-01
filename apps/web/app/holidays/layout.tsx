import { Suspense } from "react";
import "./holidays.css";
import HolidaysChrome from "./HolidaysChrome";

export default function HolidaysLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="hol-root">
      {children}
      <Suspense fallback={null}><HolidaysChrome /></Suspense>
    </div>
  );
}
