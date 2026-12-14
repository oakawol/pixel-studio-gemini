import { type TextValue, tx } from "@/i18n/locales";
import { z } from "zod";
import { type Capability, CostAmount, type CostEstimate, type PlanOperation } from "@/contracts";
import { DomainFailure } from "../errors";
import { checkBaseUrl, decodeImage, failOnStatus, providerFetch, resolveSecret, toDataUrl } from "./http";
import { ProviderError, type ProviderAdapter, type ProviderImage, type ProviderResult, type ProviderSubmitRequest, type RemoteStatus, type SubmitOutcome } from "./types";
import { type GenericRoute, genericCanvas, genericCapabilities, genericLimits, genericSupports, genericWantsAlpha, genericWantsOpaque, ratio } from "./generic-route";
import { resolveNvidiaImageModel, type NvidiaImageModel } from "@/lib/nvidia-models";

/**
 * Adaptadores reais (03 §integrações): API customizada com contrato OpenAI
 * Images e OpenRouter Images. Capacidades declaradas por
 * operação; segredo resolvido no worker pelo nome da variável de ambiente.
 */

export interface AdapterProfile {
  id: string;
  baseUrl: string;
  secretRef: string | null;
  model: string | null;
  secretValue?: string | null;
  accountIdValue?: string | null;
}

// ---------------------------------------------------------------------------
// Configurações por transporte (validadas ao salvar o perfil)
// ---------------------------------------------------------------------------

export const OpenAIImagesConfig = z.strictObject({
  size: z.string().regex(/^(auto|\d+x\d+)$/).default("1024x1024"),
  quality: z.enum(["auto", "low", "medium", "high"]).optional(),
  transparent: z.boolean().default(true),
  /** Máximo de imagens de entrada em `images/edits` (0 = sem referências). */
  maxReferences: z.number().int().min(0).max(16).default(16),
  /** Nome do campo multipart: `image[]` (exemplos oficiais) ou `image` (schema). */
  multipartField: z.enum(["image[]", "image"]).default("image[]"),
  supportsMask: z.boolean().default(true),
  /** Hosts dos quais baixar imagens quando o serviço responde com URL. */
  allowedDownloadHosts: z.array(z.string()).default([]),
  /** Preço por imagem informado pelo operador; sem ele o custo é desconhecido. */
  pricePerImage: CostAmount.nullable().default(null),
  timeoutMs: z.number().int().positive().default(180_000),
});

export const OpenRouterConfig = z.strictObject({
  provider: z.strictObject({ only: z.array(z.string()).optional(), allow_fallbacks: z.boolean().optional() }).optional(),
  resolution: z.enum(["512", "768", "1K", "1.5K", "2K", "4K"]).optional(),
  quality: z.enum(["auto", "low", "medium", "high"]).optional(),
  /**
   * Alfa nativo da rota. `single_reference`: só com exatamente uma referência
   * (Seedream 5.0 Flash); nos demais pedidos o plano usa fundo de cor-chave.
   */
  transparent: z.union([z.boolean(), z.literal("single_reference")]).default(false),
  /** `supported_parameters.input_references.max` do endpoint escolhido. */
  maxReferences: z.number().int().min(0).max(16).default(0),
  aspectRatio: z.string().regex(/^(auto|\d+(\.\d+)?:\d+(\.\d+)?)$/).optional(),
  /** Preço por imagem gerada lido do catálogo da rota (USD). */
  pricePerImageUsd: z.number().nonnegative().optional(),
  timeoutMs: z.number().int().positive().default(180_000),
});

const OPENAI_BILLING_CODES = [
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
];

function host(baseUrl: string): string {
  return checkBaseUrl(baseUrl).host;
}

function join(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function unknownCost(reason: TextValue): CostEstimate {
  return { kind: "unknown", reason };
}

function noPolling(): never {
  throw new ProviderError("rejected", tx("Este transporte responde de forma síncrona; não há job remoto a consultar", "This transport responds synchronously; there is no remote job to poll"));
}

// ---------------------------------------------------------------------------
// API customizada com contrato OpenAI Images
// ---------------------------------------------------------------------------

export class OpenAIImagesAdapter implements ProviderAdapter {
  readonly transport = "openai_images" as const;
  readonly idempotentSubmit = false;
  readonly pollIntervalMs = 0;
  /** `/images/edits`: alfa 0 marca a região editável (a convenção interna é convertida, não reinterpretada). */
  readonly maskEncoding = "alpha_zero_edits" as const;
  private readonly config: z.infer<typeof OpenAIImagesConfig>;

  constructor(
    private readonly profile: AdapterProfile,
    config: unknown,
  ) {
    this.config = OpenAIImagesConfig.parse(config ?? {});
    if (!profile.model) throw new DomainFailure("validation_failed", tx("Perfil OpenAI Images exige o ID do modelo", "An OpenAI Images profile requires the model ID"));
    checkBaseUrl(profile.baseUrl);
  }

  capabilities(operation: PlanOperation): Capability[] {
    if (operation === "generate_asset") {
      return [
        "text_to_image",
        ...(this.config.maxReferences > 0 ? (["image_references", "image_edit"] as const) : []),
        ...(this.config.transparent ? (["alpha_output"] as const) : []),
      ];
    }
    if (operation === "inpaint") return this.config.supportsMask ? ["image_edit", "native_mask"] : ["image_edit"];
    return [];
  }

  limits(operation: PlanOperation) {
    return operation === "generate_asset" || operation === "inpaint" ? { maxReferences: this.config.maxReferences } : {};
  }

  estimate(_operation: PlanOperation, parts: number): CostEstimate {
    const price = this.config.pricePerImage;
    return price
      ? { kind: "known", amount: { amount: price.amount * parts, unit: price.unit }, basis: tx(`${parts} imagem(ns) × preço informado no perfil`, `${parts} image(s) × price set in the profile`) }
      : unknownCost(tx("A API informa uso em tokens, sem preço; cadastre o preço por imagem no perfil para estimar", "The API reports usage in tokens, without a price; set the per-image price in the profile to get an estimate"));
  }

  async submit(req: ProviderSubmitRequest, signal: AbortSignal): Promise<SubmitOutcome> {
    const auth = { authorization: `Bearer ${resolveSecret(this.profile.secretRef, this.profile.secretValue)}` };
    const common = { allowedHost: host(this.profile.baseUrl), signal, timeoutMs: this.config.timeoutMs };
    const params = req.params as { transparent?: boolean };
    const options = {
      model: this.profile.model!,
      size: this.config.size,
      output_format: "png",
      ...(this.config.quality ? { quality: this.config.quality } : {}),
      ...(params.transparent && this.config.transparent ? { background: "transparent" } : {}),
    };

    let res;
    if (req.operation === "generate_asset" && req.references.length === 0) {
      res = await providerFetch(join(this.profile.baseUrl, "images/generations"), {
        ...common,
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ ...options, prompt: req.prompt, n: 1 }),
      });
    } else if (req.operation === "generate_asset" || req.operation === "inpaint") {
      const images = req.operation === "inpaint" ? req.references.filter((r) => r.role === "source") : req.references;
      if (images.length === 0 || images.length > Math.max(1, this.config.maxReferences)) {
        throw new DomainFailure("capability_missing", tx(`O perfil aceita até ${this.config.maxReferences} imagens de entrada`, `The provider profile accepts up to ${this.config.maxReferences} input images`));
      }
      const form = new FormData();
      // A ordem das partes é a ordem das referências; a primeira é a base.
      for (const [i, ref] of images.entries()) form.append(this.config.multipartField, new Blob([Buffer.from(ref.bytes)], { type: ref.mime }), `ref-${i}.png`);
      if (req.operation === "inpaint") {
        // Máscara já codificada para este transporte: alfa 0 = área editável (alfa = 255 − E).
        const mask = req.references.find((r) => r.role === "remote_mask");
        if (!mask) throw new DomainFailure("validation_failed", tx("Inpainting OpenAI exige a máscara codificada como alfa (papel remote_mask)", "OpenAI inpainting requires the mask encoded as alpha (remote_mask role)"));
        form.append("mask", new Blob([Buffer.from(mask.bytes)], { type: "image/png" }), "mask.png");
      }
      form.append("prompt", req.prompt);
      for (const [k, v] of Object.entries(options)) form.append(k, String(v));
      form.append("n", "1");
      res = await providerFetch(join(this.profile.baseUrl, "images/edits"), { ...common, method: "POST", headers: auth, body: form });
    } else {
      throw new DomainFailure("capability_missing", tx(`Operação ${req.operation} não suportada pela API OpenAI Images`, `Operation ${req.operation} is not supported by the OpenAI Images API`));
    }
    failOnStatus(res, { billingCodes: OPENAI_BILLING_CODES });
    const body = res.json<{ data?: { b64_json?: string; url?: string }[] }>();
    const images: ProviderImage[] = [];
    for (const item of body.data ?? []) {
      if (item.b64_json) images.push(decodeImage(item.b64_json));
      else if (item.url) images.push(await this.download(item.url, signal));
    }
    if (images.length === 0) throw new ProviderError("rejected", tx("A resposta não trouxe imagem (possível recusa ou resposta só com texto)", "The response contained no image (possible refusal or a text-only response)"));
    const price = this.config.pricePerImage;
    return { kind: "sync", images, cost: price ? { amount: price.amount * images.length, unit: price.unit } : null };
  }

  /** URL de resultado: só de host autorizado, sem repassar a credencial. */
  private async download(url: string, signal: AbortSignal): Promise<ProviderImage> {
    let target: URL;
    try {
      target = checkBaseUrl(url); // https, ou http só em loopback
    } catch {
      throw new ProviderError("rejected", tx(`URL de resultado insegura: ${url.slice(0, 80)}`, `Unsafe result URL: ${url.slice(0, 80)}`));
    }
    if (!this.config.allowedDownloadHosts.includes(target.host)) {
      throw new ProviderError("rejected", tx(`Resposta aponta para host não autorizado para download: ${target.host}`, `Response points to a host not allowed for download: ${target.host}`));
    }
    const res = await providerFetch(url, { allowedHost: target.host, signal, timeoutMs: this.config.timeoutMs });
    failOnStatus(res);
    return decodeImage(Buffer.from(res.bytes).toString("base64"));
  }

  poll(): Promise<RemoteStatus> {
    return Promise.resolve(noPolling());
  }

  fetchResult(): Promise<ProviderResult> {
    return Promise.resolve(noPolling());
  }
}

// ---------------------------------------------------------------------------
// OpenRouter Images
// ---------------------------------------------------------------------------

// Defaults for the two reference routes qualified in MODELS.md. Explicit route
// or limit settings and custom endpoints keep their existing configuration.
const knownOpenRouterRoutes: Record<string, z.input<typeof OpenRouterConfig>> = {
  "google/gemini-3.1-flash-image": { maxReferences: 14, provider: { only: ["google-vertex/us"], allow_fallbacks: false } },
  "openai/gpt-image-2.6-flare": { maxReferences: 16, transparent: true, provider: { only: ["openai"], allow_fallbacks: false } },
};

export class OpenRouterAdapter implements ProviderAdapter {
  readonly transport = "openrouter_images" as const;
  readonly idempotentSubmit = false;
  readonly pollIntervalMs = 0;
  private readonly config: z.infer<typeof OpenRouterConfig>;
  private readonly route: GenericRoute;

  constructor(
    private readonly profile: AdapterProfile,
    config: unknown,
  ) {
    if (!profile.model) throw new DomainFailure("validation_failed", tx("Perfil OpenRouter exige o ID do modelo", "An OpenRouter profile requires the model ID"));
    const endpoint = checkBaseUrl(profile.baseUrl);
    const preset = endpoint.origin === "https://openrouter.ai" ? knownOpenRouterRoutes[profile.model] : undefined;
    const input = config ?? {};
    this.config = OpenRouterConfig.parse(preset && typeof input === "object" && !Array.isArray(input) && !("provider" in input) && !("maxReferences" in input)
      ? { ...preset, ...input }
      : input);
    this.route = { maxReferences: this.config.maxReferences, transparent: this.config.transparent };
  }

  capabilities(operation: PlanOperation): Capability[] {
    return genericCapabilities(operation, this.route);
  }

  limits(operation: PlanOperation) {
    return genericLimits(operation, this.route);
  }

  estimate(_operation: PlanOperation, parts: number): CostEstimate {
    const price = this.config.pricePerImageUsd;
    return price !== undefined
      ? { kind: "known", amount: { amount: Math.round(price * parts * 1e6) / 1e6, unit: "USD" }, basis: tx(`${parts} imagem(ns) × US$ ${price} (catálogo da rota)`, `${parts} image(s) × US$ ${price} (route catalog)`) }
      : unknownCost(tx("O provedor informa o valor depois de gerar", "The provider reports the charge after generating"));
  }

  async submit(req: ProviderSubmitRequest, signal: AbortSignal): Promise<SubmitOutcome> {
    if (!genericSupports(req.operation)) {
      throw new DomainFailure("capability_missing", tx(`Operação ${req.operation} não suportada pelo OpenRouter`, `Operation ${req.operation} is not supported by OpenRouter`));
    }
    if (req.references.length > this.config.maxReferences) {
      throw new DomainFailure("capability_missing", tx(`A rota aceita até ${this.config.maxReferences} referências; o pedido tem ${req.references.length}`, `The route accepts up to ${this.config.maxReferences} references; the request has ${req.references.length}`));
    }
    const alpha = genericWantsAlpha(req, this.route);
    // Proporção do canvas fixado pelo plano (folha, fonte do candidato, atlas, cena, tira); senão a do perfil.
    const canvas = genericCanvas(req);
    const aspect = canvas ? ratio(canvas) : this.config.aspectRatio;
    const res = await providerFetch(join(this.profile.baseUrl, "images"), {
      allowedHost: host(this.profile.baseUrl),
      signal,
      timeoutMs: this.config.timeoutMs,
      method: "POST",
      headers: { authorization: `Bearer ${resolveSecret(this.profile.secretRef, this.profile.secretValue)}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: this.profile.model,
        prompt: req.prompt,
        n: 1,
        output_format: "png",
        ...(alpha ? { background: "transparent" } : {}),
        ...(genericWantsOpaque(req, alpha, this.route) ? { background: "opaque" } : {}),
        ...(this.config.resolution ? { resolution: this.config.resolution } : {}),
        ...(aspect ? { aspect_ratio: aspect } : {}),
        ...(this.config.quality ? { quality: this.config.quality } : {}),
        ...(this.config.provider ? { provider: this.config.provider } : {}),
        ...(req.references.length
          ? { input_references: req.references.map((r) => ({ type: "image_url", image_url: { url: toDataUrl(r.bytes, r.mime) } })) }
          : {}),
      }),
    });
    failOnStatus(res);
    const body = res.json<{ data?: { b64_json?: string }[]; usage?: { cost?: number | null } }>();
    const images = (body.data ?? []).filter((d) => d.b64_json).map((d) => decodeImage(d.b64_json!));
    if (images.length === 0) throw new ProviderError("rejected", tx("A resposta não trouxe imagem", "The response contained no image"));
    const cost = typeof body.usage?.cost === "number" ? { amount: body.usage.cost, unit: "USD" } : null;
    return { kind: "sync", images, cost };
  }

  poll(): Promise<RemoteStatus> {
    return Promise.resolve(noPolling());
  }

  fetchResult(): Promise<ProviderResult> {
    return Promise.resolve(noPolling());
  }

  /** Descoberta gratuita: limites e preço da rota do modelo (sem credencial). */
  async discover(signal: AbortSignal) {
    const res = await providerFetch(join(this.profile.baseUrl, `images/models/${this.profile.model}/endpoints`), {
      allowedHost: host(this.profile.baseUrl),
      signal,
      timeoutMs: 30_000,
    });
    failOnStatus(res);
    const body = res.json<{
      endpoints?: { provider_tag: string | null; supported_parameters?: Record<string, { type: string; max?: number; values?: string[] }>; pricing?: unknown[] }[];
    }>();
    return (body.endpoints ?? []).map((e) => ({
      providerTag: e.provider_tag,
      maxReferences: e.supported_parameters?.input_references?.max ?? 0,
      transparent: e.supported_parameters?.background?.values?.includes("transparent") ?? false,
      pricing: e.pricing ?? [],
    }));
  }
}

// ---------------------------------------------------------------------------
// Google AI Studio (Gemini API)
// ---------------------------------------------------------------------------

export const GOOGLE_AI_STUDIO_DEFAULT_MODEL = "gemini-3.1-flash-lite-image";

export const GoogleAiStudioConfig = z.strictObject({
  /** Gemini image models accept several reference images; cap locally before sending. */
  maxReferences: z.number().int().min(0).max(16).default(14),
  /** Gemini image output has no native alpha channel; transparent requests use the local chroma-key pipeline. */
  transparent: z.literal(false).default(false),
  aspectRatio: z.string().regex(/^(auto|\d+(\.\d+)?:\d+(\.\d+)?)$/).optional(),
  imageSize: z.enum(["512", "1K", "2K", "4K"]).optional(),
  timeoutMs: z.number().int().positive().default(180_000),
});

export class GoogleAiStudioAdapter implements ProviderAdapter {
  readonly transport = "google_ai_studio" as const;
  readonly idempotentSubmit = false;
  readonly pollIntervalMs = 0;
  private readonly config: z.infer<typeof GoogleAiStudioConfig>;
  private readonly route: GenericRoute;
  readonly model: string;

  constructor(
    private readonly profile: AdapterProfile,
    config: unknown,
  ) {
    checkBaseUrl(profile.baseUrl);
    this.config = GoogleAiStudioConfig.parse(config ?? {});
    this.route = { maxReferences: this.config.maxReferences, transparent: false };
    this.model = profile.model?.trim() || GOOGLE_AI_STUDIO_DEFAULT_MODEL;
  }

  capabilities(operation: PlanOperation): Capability[] {
    return genericCapabilities(operation, this.route);
  }

  limits(operation: PlanOperation) {
    return genericLimits(operation, this.route);
  }

  estimate(operation: PlanOperation, parts: number): CostEstimate {
    void operation; void parts;
    return unknownCost(tx("O Google AI Studio não informa o preço na resposta; confira o uso no Google AI Studio", "Google AI Studio does not report the price in the response; check usage in Google AI Studio"));
  }

  async submit(req: ProviderSubmitRequest, signal: AbortSignal): Promise<SubmitOutcome> {
    if (!genericSupports(req.operation)) {
      throw new DomainFailure("capability_missing", tx(`Operação ${req.operation} não suportada pelo Google AI Studio`, `Operation ${req.operation} is not supported by Google AI Studio`));
    }
    if (req.references.length > this.config.maxReferences) {
      throw new DomainFailure("capability_missing", tx(`O perfil aceita até ${this.config.maxReferences} referências; o pedido tem ${req.references.length}`, `The provider profile accepts up to ${this.config.maxReferences} references; the request has ${req.references.length}`));
    }
    const canvas = genericCanvas(req);
    const aspect = canvas ? ratio(canvas) : this.config.aspectRatio;
    const parts: Record<string, unknown>[] = [{ text: req.prompt }];
    for (const ref of req.references) {
      parts.push({ inlineData: { mimeType: ref.mime, data: Buffer.from(ref.bytes).toString("base64") } });
    }
    const res = await providerFetch(join(this.profile.baseUrl, `models/${encodeURIComponent(this.model)}:generateContent`), {
      allowedHost: host(this.profile.baseUrl),
      signal,
      timeoutMs: this.config.timeoutMs,
      method: "POST",
      headers: { "x-goog-api-key": resolveSecret(this.profile.secretRef, this.profile.secretValue), "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseModalities: ["IMAGE", "TEXT"],
          ...(aspect && aspect !== "auto" || this.config.imageSize
            ? { imageConfig: { ...(aspect && aspect !== "auto" ? { aspectRatio: aspect } : {}), ...(this.config.imageSize ? { imageSize: this.config.imageSize } : {}) } }
            : {}),
        },
      }),
    });
    failOnStatus(res);
    const body = res.json<{
      candidates?: { content?: { parts?: { text?: string; inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }[] } }[];
      promptFeedback?: { blockReason?: string };
    }>();
    const images: ProviderImage[] = [];
    for (const candidate of body.candidates ?? []) {
      for (const part of candidate.content?.parts ?? []) {
        const data = part.inlineData?.data ?? part.inline_data?.data;
        if (data) images.push(decodeImage(data));
      }
    }
    if (images.length === 0) {
      const reason = body.promptFeedback?.blockReason;
      throw new ProviderError("rejected", reason
        ? tx(`O Google AI Studio bloqueou o pedido (${reason})`, `Google AI Studio blocked the request (${reason})`)
        : tx("A resposta do Google AI Studio não trouxe imagem", "The Google AI Studio response contained no image"));
    }
    return { kind: "sync", images, cost: null };
  }

  /** Free connectivity/model check. The key travels only in the header, never in the URL. */
  async check(signal: AbortSignal): Promise<{ ok: boolean; message: TextValue; details?: unknown }> {
    const res = await providerFetch(join(this.profile.baseUrl, `models/${encodeURIComponent(this.model)}`), {
      allowedHost: host(this.profile.baseUrl),
      signal,
      timeoutMs: 30_000,
      headers: { "x-goog-api-key": resolveSecret(this.profile.secretRef, this.profile.secretValue) },
    });
    failOnStatus(res);
    const body = res.json<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }>();
    const methods = body.supportedGenerationMethods ?? [];
    const ok = methods.length === 0 || methods.includes("generateContent");
    return {
      ok,
      message: ok
        ? tx(`Modelo ${this.model} acessível no Google AI Studio`, `Model ${this.model} is accessible in Google AI Studio`)
        : tx(`Modelo ${this.model} não aceita generateContent`, `Model ${this.model} does not support generateContent`),
      details: { model: body.name ?? this.model, displayName: body.displayName ?? null, supportedGenerationMethods: methods },
    };
  }

  poll(): Promise<RemoteStatus> {
    return Promise.resolve(noPolling());
  }

  fetchResult(): Promise<ProviderResult> {
    return Promise.resolve(noPolling());
  }
}

// ---------------------------------------------------------------------------
// NVIDIA NIM hosted image models (one key, selectable model per profile)
// ---------------------------------------------------------------------------

export const NVIDIA_QWEN_IMAGE_DEFAULT_MODEL = "black-forest-labs/flux-3-image-klein";
export { NVIDIA_IMAGE_MODELS } from "@/lib/nvidia-models";


export const NvidiaImageConfig = z.strictObject({
  /**
   * Hosted NVIDIA preview routes do not accept a user's own reference image.
   * Editing models accept only predefined example images there, so every
   * hosted NVIDIA profile is honestly text-to-image only in Pixel Studio.
   */
  maxReferences: z.literal(0).default(0),
  transparent: z.literal(false).default(false),
  timeoutMs: z.number().int().positive().default(300_000),
});
/** Backwards-compatible name from the first Qwen-only version. */
export const NvidiaQwenImageConfig = NvidiaImageConfig;

export class NvidiaImageAdapter implements ProviderAdapter {
  // Transport id kept from the Qwen-only version so saved profiles keep working.
  readonly transport = "nvidia_qwen_image" as const;
  readonly idempotentSubmit = false;
  readonly pollIntervalMs = 0;
  private readonly config: z.infer<typeof NvidiaImageConfig>;
  private readonly route: GenericRoute = { maxReferences: 0, transparent: false };
  readonly model: string;
  readonly catalogModel: NvidiaImageModel;

  constructor(
    private readonly profile: AdapterProfile,
    config: unknown,
  ) {
    checkBaseUrl(profile.baseUrl);
    this.config = NvidiaImageConfig.parse(config ?? {});
    const resolved = resolveNvidiaImageModel(profile.model);
    if (!resolved) {
      throw new DomainFailure("validation_failed", tx(`Modelo NVIDIA não suportado: ${profile.model}. Escolha um modelo da lista NVIDIA NIM`, `Unsupported NVIDIA model: ${profile.model}. Choose a model from the NVIDIA NIM list`));
    }
    this.catalogModel = resolved;
    this.model = resolved.id;
  }

  capabilities(operation: PlanOperation): Capability[] {
    return genericCapabilities(operation, this.route);
  }

  limits(operation: PlanOperation) {
    return genericLimits(operation, this.route);
  }

  estimate(operation: PlanOperation, parts: number): CostEstimate {
    void operation; void parts;
    return unknownCost(tx("O NVIDIA NIM não informa o preço na resposta; confira o uso no NVIDIA Build", "NVIDIA NIM does not report the price in the response; check usage in NVIDIA Build"));
  }

  private requestBody(req: ProviderSubmitRequest): Record<string, unknown> {
    // Verified live 2026-12-14: both working Klein routes accept only
    // { prompt }. seed and mode return 422 extra_forbidden.
    return { prompt: req.prompt };
  }

  async submit(req: ProviderSubmitRequest, signal: AbortSignal): Promise<SubmitOutcome> {
    if (req.references.length > 0) {
      throw new DomainFailure("capability_missing", tx("Os modelos NVIDIA hospedados não aceitam imagens de referência do projeto nesta rota preview; use Gemini, OpenRouter, OpenAI Images para edição com referência", "Hosted NVIDIA models do not accept project reference images on this preview route; use Gemini, OpenRouter, OpenAI Images for reference editing"));
    }
    if (!genericSupports(req.operation) || this.capabilities(req.operation).length === 0) {
      throw new DomainFailure("capability_missing", tx(`Operação ${req.operation} não suportada por ${this.catalogModel.label} hospedado (só texto para imagem)`, `Operation ${req.operation} is not supported by hosted ${this.catalogModel.label} (text-to-image only)`));
    }
    const res = await providerFetch(join(this.profile.baseUrl, this.model), {
      allowedHost: host(this.profile.baseUrl),
      signal,
      timeoutMs: this.config.timeoutMs,
      method: "POST",
      headers: { authorization: `Bearer ${resolveSecret(this.profile.secretRef, this.profile.secretValue)}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(this.requestBody(req)),
    });
    failOnStatus(res);
    const body = res.json<{ artifacts?: { base64?: string; finishReason?: string }[] }>();
    const images: ProviderImage[] = [];
    for (const artifact of body.artifacts ?? []) {
      if (artifact.finishReason && artifact.finishReason !== "SUCCESS") {
        throw new ProviderError("rejected", tx(`O NVIDIA NIM recusou a geração (${artifact.finishReason})`, `NVIDIA NIM refused the generation (${artifact.finishReason})`));
      }
      if (artifact.base64) images.push(decodeImage(artifact.base64));
    }
    if (images.length === 0) throw new ProviderError("rejected", tx("A resposta do NVIDIA NIM não trouxe imagem", "The NVIDIA NIM response contained no image"));
    return { kind: "sync", images, cost: null };
  }

  /** No free model-read endpoint is documented for these hosted routes, so only verify the key is configured. */
  async check(signal: AbortSignal): Promise<{ ok: boolean; message: TextValue; details?: unknown }> {
    void signal;
    resolveSecret(this.profile.secretRef, this.profile.secretValue);
    return {
      ok: true,
      message: tx(`Chave configurada para ${this.model}; nenhuma geração foi feita`, `Key configured for ${this.model}; no generation was run`),
      details: { model: this.model, endpoint: join(this.profile.baseUrl, this.model) },
    };
  }

  poll(): Promise<RemoteStatus> {
    return Promise.resolve(noPolling());
  }

  fetchResult(): Promise<ProviderResult> {
    return Promise.resolve(noPolling());
  }
}

/** Backwards-compatible name from the first Qwen-only version. */
export const NvidiaQwenImageAdapter = NvidiaImageAdapter;
export type NvidiaQwenImageAdapter = NvidiaImageAdapter;

export const CLOUDFLARE_IMAGE_MODELS = [
  "@cf/black-forest-labs/flux-1-schnell",
  "@cf/black-forest-labs/flux-2-klein-4b",
  "@cf/black-forest-labs/flux-2-klein-9b",
  "@cf/leonardo/phoenix-1.0",
  "@cf/leonardo/lucid-origin",
] as const;
export const CloudflareWorkersAiConfig = z.strictObject({ timeoutMs: z.number().int().positive().default(300_000) });
export class CloudflareWorkersAiAdapter implements ProviderAdapter {
  readonly transport = "cloudflare_workers_ai" as const;
  readonly idempotentSubmit = false;
  readonly pollIntervalMs = 0;
  private readonly config: z.infer<typeof CloudflareWorkersAiConfig>;
  private readonly route: GenericRoute = { maxReferences: 0, transparent: false };
  readonly model: string;
  constructor(private readonly profile: AdapterProfile, config: unknown) {
    checkBaseUrl(profile.baseUrl);
    this.config = CloudflareWorkersAiConfig.parse(config ?? {});
    if (!CLOUDFLARE_IMAGE_MODELS.includes(profile.model as never)) throw new DomainFailure("validation_failed", tx(`Modelo Cloudflare não suportado: ${profile.model}`, `Unsupported Cloudflare model: ${profile.model}`));
    this.model = profile.model!;
  }
  capabilities(operation: PlanOperation): Capability[] { return genericCapabilities(operation, this.route); }
  limits(operation: PlanOperation) { return genericLimits(operation, this.route); }
  estimate(): CostEstimate { return unknownCost(tx("Cloudflare Workers AI cobra em Neurons; confira o uso no painel", "Cloudflare Workers AI bills in Neurons; check usage in the dashboard")); }
  async submit(req: ProviderSubmitRequest, signal: AbortSignal): Promise<SubmitOutcome> {
    if (req.references.length || !genericSupports(req.operation)) throw new DomainFailure("capability_missing", tx("Cloudflare Workers AI aqui é só texto para imagem", "Cloudflare Workers AI here is text-to-image only"));
    const accountId = this.profile.accountIdValue || process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!accountId) throw new DomainFailure("capability_missing", tx("Account ID Cloudflare ausente nas Settings premium", "Missing Cloudflare account ID in premium Settings"));
    const multipart = this.model.includes("flux-2-klein");
    const form = new FormData();
    if (multipart) form.set("prompt", req.prompt);
    const res = await providerFetch(join(this.profile.baseUrl, `accounts/${encodeURIComponent(accountId)}/ai/run/${this.model}`), {
      allowedHost: host(this.profile.baseUrl), signal, timeoutMs: this.config.timeoutMs, method: "POST",
      headers: { authorization: `Bearer ${resolveSecret(this.profile.secretRef, this.profile.secretValue)}`, ...(multipart ? {} : { "content-type": "application/json" }), accept: "application/json" },
      body: multipart ? form : JSON.stringify({ prompt: req.prompt }),
    });
    failOnStatus(res);
    const body = res.json<{ result?: { image?: string }; image?: string }>();
    const image = body.result?.image ?? body.image;
    if (!image) throw new ProviderError("rejected", tx("A resposta do Cloudflare não trouxe imagem", "The Cloudflare response contained no image"));
    return { kind: "sync", images: [decodeImage(image)], cost: null };
  }
  async check(): Promise<{ ok: boolean; message: TextValue }> {
    resolveSecret(this.profile.secretRef, this.profile.secretValue);
    if (!this.profile.accountIdValue && !process.env.CLOUDFLARE_ACCOUNT_ID) throw new DomainFailure("capability_missing", tx("Account ID Cloudflare ausente", "Missing Cloudflare account ID"));
    return { ok: true, message: tx(`Cloudflare configurado para ${this.model}`, `Cloudflare configured for ${this.model}`) };
  }
  poll(): Promise<RemoteStatus> { return Promise.resolve(noPolling()); }
  fetchResult(): Promise<ProviderResult> { return Promise.resolve(noPolling()); }
}
