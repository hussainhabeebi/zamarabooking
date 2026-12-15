import { NextResponse, type NextRequest } from "next/server";

// /app/* is the freelancer dashboard: signed-in only (the API checks the token on every call too).
export function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (path === "/app" || path.startsWith("/app/")) {
    if (!request.cookies.get("zamra_b2f_token")?.value) {
      const login = new URL("/login", request.url);
      login.searchParams.set("next", path + request.nextUrl.search);
      return NextResponse.redirect(login);
    }
  }
  return NextResponse.next();
}

export const config = { matcher: ["/app", "/app/:path*"] };
