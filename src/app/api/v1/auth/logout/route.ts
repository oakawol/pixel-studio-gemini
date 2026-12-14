import { clearSessionCookie, logout, tokenFromRequest } from "@/server/auth";
import { api, json } from "@/server/http";

export const POST = api(async (req, { studio }) => {
  logout(studio, tokenFromRequest(req));
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
});
