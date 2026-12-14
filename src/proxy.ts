import { NextResponse, type NextRequest } from "next/server";

const PUBLIC = ["/login", "/api/v1/health", "/api/v1/auth/"];

export function proxy(req: NextRequest) {
  const authRequired = (process.env.PIXEL_STUDIO_AUTH_REQUIRED ?? (process.env.NODE_ENV === "production" ? "1" : "0")) === "1";
  if (!authRequired) return NextResponse.next();
  const path = req.nextUrl.pathname;
  if (PUBLIC.some((p) => path === p || path.startsWith(p))) return NextResponse.next();
  if (req.cookies.has("pixel_studio_session")) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ code: "unauthorized", message: "Login required" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|studio-icon.svg|assets/|opengraph-image).*)"],
};
