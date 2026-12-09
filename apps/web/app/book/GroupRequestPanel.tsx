"use client";
// Sheet group fares (docs/group-requests.md): no traveller form or payment. The request was saved when
// this page opened; REQUEST FOR BOOKING sends it to our team on WhatsApp and marks it SUBMITTED.
import { useState, type FormEvent } from "react";
import { BUSINESS } from "../lib/business";
import { browserKey, checkWhatsApp, whatsappLink, type GroupRequest } from "../lib/group-request";

export default function GroupRequestPanel({ apiUrl, token, request, onSubmitted, flight }: {
  apiUrl: string; token: string; request: GroupRequest; onSubmitted: (r: GroupRequest) => void;
  flight: { origin: string; destination: string; date: string; label: string; travellers: string };
}) {
  // Prefilled from the account, else from the name + mobile number entered on the sign-in page.
  const remembered = (() => {
    try { return JSON.parse(localStorage.getItem("zb_signin") ?? "{}") as { country?: string; mobile?: string; name?: string }; } catch { return {}; }
  })();
  const [name, setName] = useState(request.name ?? remembered.name ?? "");
  const [phone, setPhone] = useState(request.phone ?? (remembered.mobile ? `${remembered.country ?? "+91"} ${remembered.mobile}` : ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const wa = whatsappLink(BUSINESS.groupWhatsappHref, { requestNo: request.requestNo, origin: flight.origin, destination: flight.destination, date: flight.date, flight: flight.label, travellers: flight.travellers, name: name || request.name });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (name.trim().length < 2) { setError("Please enter your name."); return; }
    const bad = checkWhatsApp(phone);
    if (bad) { setError(bad); return; }
    setBusy(true);
    try {
      const res = await fetch(`${apiUrl}/api/group-fares/requests/${encodeURIComponent(request.id)}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-tenant-slug": "zamra", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ name: name.trim(), phone: phone.trim(), browserKey: browserKey() }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? "We couldn't send your request. Please contact us on WhatsApp.");
      onSubmitted(d.request as GroupRequest);
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't send your request. Please contact us on WhatsApp.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card groupReq" aria-label="Traveller details">
      <h2>Traveller details</h2>
      <div className="groupReqMsg">
        <p><b>For Booking &amp; Ticket Confirmation</b></p>
        <p>Please contact our team on WhatsApp: <a href={wa} target="_blank" rel="noopener noreferrer"><b>{BUSINESS.groupWhatsapp.replace(/^\+91\s*/, "")}</b></a></p>
        <p>Or click the <b>REQUEST FOR BOOKING</b> button below to submit your booking request.<br />Our team will contact you shortly.</p>
        <hr />
        <p lang="ml"><b>ടിക്കറ്റ് ബുക്കിംഗിനും സ്ഥിരീകരണത്തിനും</b></p>
        <p lang="ml">ദയവായി ഞങ്ങളുടെ ടീമുമായി WhatsApp വഴി ബന്ധപ്പെടുക.</p>
        <p lang="ml"><b>WhatsApp: <a href={wa} target="_blank" rel="noopener noreferrer">{BUSINESS.groupWhatsapp.replace(/^\+91\s*/, "")}</a></b></p>
        <p lang="ml">അല്ലെങ്കിൽ താഴെയുള്ള <b>REQUEST FOR BOOKING</b> ബട്ടണിൽ ക്ലിക്ക് ചെയ്ത് നിങ്ങളുടെ ബുക്കിംഗ് റിക്വസ്റ്റ് സമർപ്പിക്കുക.<br />ഞങ്ങളുടെ ടീം ഉടൻ നിങ്ങളെ ബന്ധപ്പെടുന്നതാണ്.</p>
      </div>

      {request.submitted ? (
        <div className="groupReqDone" role="status">
          <b>✓ Request submitted · {request.requestNo}</b>
          <span>Thank you{request.name ? `, ${request.name}` : ""}. Our team will contact you shortly on WhatsApp{request.phone ? ` (${request.phone})` : ""}.</span>
          <span lang="ml">നിങ്ങളുടെ റിക്വസ്റ്റ് ലഭിച്ചു. ഞങ്ങളുടെ ടീം ഉടൻ ബന്ധപ്പെടുന്നതാണ്.</span>
          <a className="groupReqWa" href={wa} target="_blank" rel="noopener noreferrer">Chat on WhatsApp</a>
        </div>
      ) : (
        <form onSubmit={submit} className="grid groupReqForm">
          <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" /></label>
          <label>WhatsApp number<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required maxLength={30} placeholder="+91 98765 43210" autoComplete="tel" /></label>
          {error && <p className="groupReqErr" role="alert">{error}</p>}
          <button type="submit" className="groupReqBtn" disabled={busy}>{busy ? "Sending…" : "REQUEST FOR BOOKING"}</button>
          <a className="groupReqWa" href={wa} target="_blank" rel="noopener noreferrer">Contact us on WhatsApp</a>
          <small>No payment online. Our team confirms seats and collects the payment directly.</small>
        </form>
      )}
    </section>
  );
}

export const groupRequestCss = `.groupReq h2{margin:0 0 10px}.groupReqMsg{background:#EEF4FB;border:1px solid #bfdbfe;border-radius:14px;padding:12px 14px;font-size:14px;line-height:1.55;color:#1e293b}.groupReqMsg p{margin:0 0 6px}.groupReqMsg hr{border:0;border-top:1px dashed #bfdbfe;margin:10px 0}.groupReqMsg a{color:#0D4B96}.groupReqForm{margin-top:14px}.groupReqErr{grid-column:1/-1;margin:0;color:#b42318;font-size:13px}.groupReqBtn{grid-column:1/-1;height:54px;border:0;border-radius:14px;background:#0D4B96;color:#fff;font-size:16px;font-weight:800;letter-spacing:.06em;cursor:pointer}.groupReqBtn:disabled{opacity:.6}.groupReqWa{grid-column:1/-1;display:block;text-align:center;padding:12px;border:1px solid #16a34a;border-radius:14px;color:#15803d;font-weight:800;text-decoration:none;background:#f0fdf4}.groupReqForm small{grid-column:1/-1;color:#667085;font-size:12px}.groupReqDone{display:flex;flex-direction:column;gap:6px;margin-top:14px;padding:14px;border-radius:14px;background:#ecfdf3;border:1px solid #abefc6;color:#05603a;font-size:14px}.groupReqDone b{font-size:16px}`;
