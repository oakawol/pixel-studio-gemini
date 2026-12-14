import { z } from "zod";
import { recordGenerationUsage } from "@/server/auth";
import { api, json, readJson } from "@/server/http";
import { jobView } from "@/server/services";

export const POST = api<{ projectId: string; jobId: string }>(async (req, { params, studio, user }) => {
  const body = await readJson(req, z.strictObject({ acknowledgePossibleCharge: z.boolean().default(false) }));
  const job = studio.db.transaction(() => {
    const existing = studio.queue.getForProject(params.projectId, params.jobId);
    if (existing.kind === "generation" && user) recordGenerationUsage(studio, user, existing.id);
    return studio.queue.retry(params.projectId, params.jobId, body);
  });
  return json({ job: jobView(studio, job) });
});
