import { z } from "zod";
import { sessionCookie, usageFor, verifyOtp } from "@/server/auth";
import { api, json, readJson } from "@/server/http";

const Input = z.strictObject({ email: z.email().max(254), code: z.string().regex(/^\d{6}$/) });

export const POST = api(async (req, { studio }) => {
  const { email, code } = await readJson(req, Input);
  const { user, token } = verifyOtp(studio, email, code);
  return json({ user, usage: usageFor(studio, user) }, 200, { "set-cookie": sessionCookie(token) });
});
