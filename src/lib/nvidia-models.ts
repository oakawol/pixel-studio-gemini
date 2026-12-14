/**
 * Hosted NVIDIA NIM image models selectable with one NVIDIA_API_KEY.
 * Endpoint: https://ai.api.nvidia.com/v1/genai/{id}
 *
 * Verified live on 2026-12-14: only the two Klein models below answered.
 * Qwen-Image, Qwen-Image 2512 and Stable Diffusion 3.5 Large returned 404.
 * FLUX.1 Dev and FLUX.1 Schnell returned 410 end of life on 2026-12-06.
 * Those dead models are not selectable. Both working routes accept only
 * { prompt }: seed and mode are rejected as extra inputs.
 * Hosted routes do not accept a user's own reference image, so every
 * hosted NVIDIA profile is text-to-image only in Pixel Studio.
 */
export const NVIDIA_IMAGE_MODELS = [
  { id: "black-forest-labs/flux-3-image-klein", label: "FLUX.3 Image Klein", kind: "klein" },
  { id: "black-forest-labs/flux.2-klein-4b", label: "FLUX.2 Klein 4B", kind: "klein" },
] as const;

export type NvidiaImageModel = (typeof NVIDIA_IMAGE_MODELS)[number];
export type NvidiaImageModelKind = NvidiaImageModel["kind"];

export const NVIDIA_DEFAULT_MODEL = "black-forest-labs/flux-3-image-klein";

const ALIASES: Record<string, string> = {
  "flux-3-image-klein": "black-forest-labs/flux-3-image-klein",
  "flux.3-image-klein": "black-forest-labs/flux-3-image-klein",
  "black-forest-labs/flux.3-image-klein": "black-forest-labs/flux-3-image-klein",
  "flux.2-klein-4b": "black-forest-labs/flux.2-klein-4b",
  "flux-2-klein-4b": "black-forest-labs/flux.2-klein-4b",
};

export function resolveNvidiaImageModel(model: string | null | undefined): NvidiaImageModel | null {
  const wanted = model?.trim() || NVIDIA_DEFAULT_MODEL;
  const id = ALIASES[wanted] ?? wanted;
  return NVIDIA_IMAGE_MODELS.find((m) => m.id === id) ?? null;
}
