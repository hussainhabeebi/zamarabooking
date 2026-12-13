const ORIGIN = "https://app.leadvyne.com";
const HOME_PAGE = "/flight-crm.html";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const target = new URL(url.pathname + url.search, ORIGIN);
    if (url.pathname === "/") target.pathname = HOME_PAGE;

    const res = await fetch(new Request(target, request), { redirect: "manual" });

    const headers = new Headers(res.headers);
    const loc = headers.get("Location");
    if (loc) headers.set("Location", loc.replace(ORIGIN, `https://${url.host}`));

    return new Response(res.body, { status: res.status, headers });
  }
};
