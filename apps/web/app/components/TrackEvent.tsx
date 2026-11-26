"use client";

// Fires one tracking event when rendered (server pages, e.g. search results), and the
// footer's "Cookie settings" link that reopens the consent banner.
import { useEffect } from "react";
import { OPEN_SETTINGS_EVENT, track, type FlightEvent } from "../lib/tracking";

export function TrackEvent({ name, event }: { name: "search" | "view_item"; event: FlightEvent }) {
  const key = JSON.stringify([name, event]);
  useEffect(() => { track(name, event); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function CookieSettingsLink() {
  return (
    <a href="#cookie-settings" onClick={(e) => { e.preventDefault(); window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT)); }}>
      Cookie settings
    </a>
  );
}
