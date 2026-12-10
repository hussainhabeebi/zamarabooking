"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fmtDateTime } from "../../../lib/api";
import { useMe } from "../../../components/Shell";

type N = { id: string; kind: string; title: string; body: string | null; link: string | null; readAt: string | null; createdAt: string };

export default function NotificationsPage() {
  const { reload } = useMe();
  const [items, setItems] = useState<N[] | null>(null);
  useEffect(() => {
    api<{ notifications: N[] }>("/api/b2f/notifications").then((r) => {
      setItems(r.notifications);
      if (r.notifications.some((n) => !n.readAt)) api("/api/b2f/notifications/read", { json: {} }).then(reload).catch(() => {});
    }).catch(() => setItems([]));
  }, [reload]);
  return (
    <>
      <div className="page-head"><div><h1>Notifications</h1><p>Payment approvals, class reminders, booking updates and announcements. Important ones also come on WhatsApp.</p></div></div>
      <div className="card">
        {!items ? <p className="muted">Loading…</p> : items.length === 0 ? <div className="empty">No notifications yet.</div> : items.map((n) => (
          <Link key={n.id} href={n.link ?? "#"} className={`notice ${n.readAt ? "" : "unread"}`}>
            <span className="dot" />
            <div className="grow"><b>{n.title}</b>{n.body && <div className="small muted" style={{ whiteSpace: "pre-line" }}>{n.body}</div>}<div className="tiny muted">{fmtDateTime(n.createdAt)}</div></div>
          </Link>
        ))}
      </div>
    </>
  );
}
