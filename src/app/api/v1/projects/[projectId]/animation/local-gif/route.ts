import { z } from "zod";
import { localGif } from "@/server/animation/local-gif";
import { api, readJson } from "@/server/http";

const Body = z.strictObject({ baseRevisionId: z.string().min(1), kind: z.enum(["walking", "running"]) });

/** GIF local a partir da folha aprovada, sem chamada ao provedor. */
export const POST = api<{ projectId: string }>(async (req, { params, studio }) => {
  const body = await readJson(req, Body);
  const gif = await localGif(studio, params.projectId, body.baseRevisionId, body.kind);
  return new Response(Buffer.from(gif), {
    headers: { "content-type": "image/gif", "content-disposition": `attachment; filename="${body.kind}.gif"` },
  });
});
