"use client";
// "Modify search" on the results pages: opens the flight search form in a pop-up, filled with the
// current search, so the customer can change anything (route, dates, travellers, cabin…) and search
// again without going back to the home page. It closes by itself once the new results page opens.
import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import SearchWidget from "../components/SearchWidget";

export default function ModifySearch({ query, className, label = "Modify search", icon = true }: {
  query: string; className?: string; label?: string; icon?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const params = useSearchParams();
  const opener = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const where = `${pathname}?${params.toString()}`;
  const openedAt = useRef(where);

  // A new search has opened its results: close the pop-up.
  useEffect(() => { if (open && where !== openedAt.current) setOpen(false); }, [where, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    const body = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.setTimeout(() => dialog.current?.focus(), 0);
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = body; opener.current?.focus(); };
  }, [open]);

  return (
    <>
      <button ref={opener} type="button" className={className} aria-haspopup="dialog"
        onClick={() => { openedAt.current = where; setOpen(true); }}>
        {icon && <span aria-hidden="true">✎</span>} {label}
      </button>
      {open && (
        <div className="modify-search-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div ref={dialog} className="modify-search-dialog home-phase1" role="dialog" aria-modal="true" aria-labelledby="modify-search-title" tabIndex={-1}>
            <div className="modify-search-head">
              <h2 id="modify-search-title">Modify your search</h2>
              <button type="button" className="modify-search-close" aria-label="Close" onClick={() => setOpen(false)}>✕</button>
            </div>
            <SearchWidget initialQuery={query} inModal />
          </div>
        </div>
      )}
    </>
  );
}
