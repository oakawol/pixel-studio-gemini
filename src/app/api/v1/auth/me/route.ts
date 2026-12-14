import { usageFor } from "@/server/auth";
import { api, json } from "@/server/http";

export const GET = api(async (_req, { studio, user }) => {
  if (!user) return json({ user: null, usage: null }, studio.config.authRequired ? 401 : 200);
  return json({ user, usage: usageFor(studio, user) });
});
