import { assetLineage, deleteAsset, getAsset, listRevisions } from "@/server/catalog/catalog";
import { api, json } from "@/server/http";

export const GET = api<{ projectId: string; assetId: string }>(async (_req, { params, studio }) =>
  json({
    asset: getAsset(studio.db, params.projectId, params.assetId),
    revisions: listRevisions(studio.db, params.projectId, params.assetId),
    lineage: assetLineage(studio.db, params.projectId, params.assetId),
  }),
);

export const DELETE = api<{ projectId: string; assetId: string }>(async (_req, { params, studio }) => {
  const result = deleteAsset(studio.db, params.projectId, params.assetId);
  await Promise.all(result.orphanBlobs.map((sha) => studio.blobs.remove(sha)));
  return json({ deleted: true });
});
