"use client";
import Link from "next/link";
import { useSite } from "../../../lib/site";

export default function PortalPage() {
  const { site } = useSite();
  return (
    <section className="section">
      <div className="wrap" style={{ maxWidth: 900 }}>
        <div className="eyebrow">Booking</div>
        <h1 style={{ fontSize: 32 }}>zamrabooking.com Portal</h1>
        <p style={{ fontSize: 17 }}>ZAMRA B2F freelancers book flights for their customers through ZAMRA&apos;s own booking platform, <b>zamrabooking.com</b>.</p>
        <div className="grid-2" style={{ marginTop: 18 }}>
          <div className="card">
            <span className="badge info">Mode 1</span>
            <h3 style={{ marginTop: 8 }}>Central ZAMRA booking</h3>
            <p className="small muted">Every freelancer. Submit your customer&apos;s details from your dashboard; the ZAMRA ticketing desk checks the fare, sends you the quote and issues the ticket. You follow every step in Booking Requests.</p>
            <Link className="btn sm" href="/app/bookings/new">Send a booking request</Link>
          </div>
          <div className="card">
            <span className="badge gold">Mode 2</span>
            <h3 style={{ marginTop: 8 }}>Authorised freelancer booking</h3>
            <p className="small muted">{site?.settings.directCriteria ?? "Freelancers who meet the criteria and are approved by ZAMRA get direct access to the booking portal."}</p>
            <Link className="btn ghost sm" href="/app/bookings">Check my eligibility</Link>
          </div>
        </div>
        <div className="card" style={{ marginTop: 18 }}>
          <h3>Search fares on zamrabooking.com</h3>
          <p className="small muted">Check live fares and schedules for your customers any time.</p>
          <div className="row">
            <a className="btn" href="https://zamrabooking.com" target="_blank" rel="noreferrer">Open zamrabooking.com ↗</a>
            {site?.settings.bookingPortalUrl && <a className="btn ghost" href={site.settings.bookingPortalUrl} target="_blank" rel="noreferrer">Authorised freelancer portal ↗</a>}
          </div>
        </div>
      </div>
    </section>
  );
}
