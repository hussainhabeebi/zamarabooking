const ORIGIN = "https://app.leadvyne.com";
const HOME_PAGE = "/flight-crm.html";

const ORIGIN_HOST = new URL(ORIGIN).host;
// Responses whose text is rewritten so app.leadvyne.com links point back to this domain.
const TEXT_TYPES = /text\/|javascript|json|xml|svg|manifest/i;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const self = `https://${url.host}`;
    const target = new URL(url.pathname + url.search, ORIGIN);
    if (url.pathname === "/") target.pathname = HOME_PAGE;

    // Make the request look like it came to app.leadvyne.com directly.
    const reqHeaders = new Headers(request.headers);
    for (const h of ["Origin", "Referer"]) {
      const v = reqHeaders.get(h);
      if (v) reqHeaders.set(h, v.split(self).join(ORIGIN));
    }
    reqHeaders.delete("Accept-Encoding"); // get plain text back so it can be rewritten

    const res = await fetch(target, {
      method: request.method,
      headers: reqHeaders,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
      redirect: "manual",
    });

    if (res.status === 101) return res; // websockets pass straight through

    const swap = (s) =>
      s.split(ORIGIN).join(self)
       .split(`https:\\/\\/${ORIGIN_HOST}`).join(`https:\\/\\/${url.host}`)
       .split(`//${ORIGIN_HOST}`).join(`//${url.host}`);

    const headers = new Headers();
    for (const [k, v] of res.headers) {
      const key = k.toLowerCase();
      if (key === "set-cookie") continue; // handled below
      if (key === "content-length" || key === "content-encoding") continue;
      headers.append(k, ["location", "content-security-policy", "link", "refresh"].includes(key) ? swap(v) : v);
    }
    // Cookies: drop the Domain so the browser keeps them on this domain.
    for (const c of res.headers.getSetCookie?.() ?? []) {
      headers.append("Set-Cookie", c.replace(/;\s*domain=[^;]*/gi, ""));
    }

    const type = res.headers.get("Content-Type") || "";
    if (!TEXT_TYPES.test(type) || request.method === "HEAD" || !res.body) {
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    return new Response(swap(await res.text()), { status: res.status, statusText: res.statusText, headers });
  },
};
