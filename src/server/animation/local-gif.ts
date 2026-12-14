import { tx } from "@/i18n/locales";
import { createImage, type RgbaImage } from "@/lib/media/png";
import { getRevision } from "../catalog/catalog";
import { DomainFailure } from "../errors";
import { decodePng } from "../equipment/png";
import type { Studio } from "../studio";

/**
 * Local GIF from an approved character sheet. Text-to-image providers
 * (NVIDIA, Cloudflare) cannot take the sheet as a reference, so animation
 * panels used to stay blank for those profiles. The sheet already contains
 * standing / walking / running / sitting poses in a row, so slice the poses
 * locally and animate the walking or running pose with a bob. No provider
 * call, no quota.
 */

export type LocalGifKind = "walking" | "running";

interface Box { x0: number; y0: number; x1: number; y1: number; area: number }

/** Connected opaque regions, largest first, then sorted left to right. */
export function poseBoxes(img: RgbaImage): Box[] {
  const { width, height, data } = img;
  const seen = new Uint8Array(width * height);
  const boxes: Box[] = [];
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || data[start * 4 + 3]! <= 10) continue;
    const queue = [start];
    seen[start] = 1;
    let x0 = width, y0 = height, x1 = 0, y1 = 0, area = 0;
    while (queue.length) {
      const i = queue.pop()!;
      const x = i % width, y = Math.floor(i / width);
      area++;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      for (const n of [i - 1, i + 1, i - width, i + width]) {
        if (n < 0 || n >= width * height || seen[n]) continue;
        const nx = n % width;
        if (Math.abs(nx - x) > 1) continue;
        if (data[n * 4 + 3]! <= 10) continue;
        seen[n] = 1;
        queue.push(n);
      }
    }
    boxes.push({ x0, y0, x1, y1, area });
  }
  const big = boxes.filter((b) => b.area >= 200).sort((a, b) => b.area - a.area).slice(0, 8);
  // Keep the main row: poses share a similar baseline.
  return big.sort((a, b) => a.x0 - b.x0);
}

function crop(img: RgbaImage, box: Box): RgbaImage {
  const w = box.x1 - box.x0 + 1, h = box.y1 - box.y0 + 1;
  const out = createImage(w, h);
  for (let y = 0; y < h; y++) {
    const src = ((box.y0 + y) * img.width + box.x0) * 4;
    out.data.set(img.data.subarray(src, src + w * 4), y * w * 4);
  }
  return out;
}

/** Frames: pose with vertical bob and slight sway, feet near the bottom. */
export function gifFrames(pose: RgbaImage, kind: LocalGifKind): { frames: RgbaImage[]; delayCs: number } {
  const pad = 8;
  const w = pose.width + pad * 2, h = pose.height + pad * 2;
  const steps = kind === "walking" ? [0, -3, -5, -3, 0, -3, -5, -3] : [0, -6, -10, -6, 0, -6, -10, -6];
  const sway = kind === "walking" ? [0, 1, 2, 1, 0, -1, -2, -1] : [0, 2, 3, 2, 0, -2, -3, -2];
  const frames = steps.map((dy, i) => {
    const frame = createImage(w, h);
    for (let y = 0; y < pose.height; y++) {
      for (let x = 0; x < pose.width; x++) {
        const s = (y * pose.width + x) * 4;
        if (pose.data[s + 3]! <= 10) continue;
        const tx2 = x + pad + sway[i]!, ty = y + pad + dy;
        if (tx2 < 0 || ty < 0 || tx2 >= w || ty >= h) continue;
        frame.data.set(pose.data.subarray(s, s + 4), (ty * w + tx2) * 4);
      }
    }
    return frame;
  });
  return { frames, delayCs: kind === "walking" ? 14 : 8 };
}

// --- GIF89a encoder (256 colour palette, index 0 = transparent) ---

function palette(frames: RgbaImage[]): { colors: [number, number, number][]; index: (r: number, g: number, b: number) => number } {
  const counts = new Map<number, number>();
  for (const f of frames) {
    for (let i = 0; i < f.data.length; i += 4) {
      if (f.data[i + 3]! <= 10) continue;
      // 5 bits per channel bucket keeps the palette small and stable.
      const key = ((f.data[i]! >> 3) << 10) | ((f.data[i + 1]! >> 3) << 5) | (f.data[i + 2]! >> 3);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 255).map(([key]) => key);
  const colors: [number, number, number][] = [[0, 0, 0], ...top.map((key) => [((key >> 10) & 31) << 3, ((key >> 5) & 31) << 3, (key & 31) << 3] as [number, number, number])];
  while (colors.length < 256) colors.push([0, 0, 0]);
  const lookup = new Map(top.map((key, i) => [key, i + 1]));
  const index = (r: number, g: number, b: number) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const hit = lookup.get(key);
    if (hit !== undefined) return hit;
    let best = 1, bestDist = Infinity;
    for (let i = 1; i <= top.length; i++) {
      const c = colors[i]!;
      const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
      if (d < bestDist) { bestDist = d; best = i; }
    }
    lookup.set(key, best);
    return best;
  };
  return { colors, index };
}

function lzw(indices: Uint8Array): Uint8Array {
  const out: number[] = [];
  let buffer = 0, bits = 0;
  const emit = (code: number, size: number) => {
    buffer |= code << bits;
    bits += size;
    while (bits >= 8) { out.push(buffer & 255); buffer >>= 8; bits -= 8; }
  };
  let dict = new Map<string, number>();
  let next = 258, size = 9;
  const reset = () => { dict = new Map(); next = 258; size = 9; };
  reset();
  emit(256, size);
  let prefix = String.fromCharCode(indices[0]!);
  for (let i = 1; i < indices.length; i++) {
    const k = String.fromCharCode(indices[i]!);
    const joined = prefix + k;
    if (dict.has(joined)) { prefix = joined; continue; }
    emit(prefix.length === 1 ? prefix.charCodeAt(0) : dict.get(prefix)!, size);
    if (next < 4096) {
      dict.set(joined, next++);
      if (next > (1 << size) && size < 12) size++;
    } else {
      emit(256, size);
      reset();
    }
    prefix = k;
  }
  emit(prefix.length === 1 ? prefix.charCodeAt(0) : dict.get(prefix)!, size);
  emit(257, size);
  if (bits > 0) out.push(buffer & 255);
  return new Uint8Array(out);
}

export function encodeGif(frames: RgbaImage[], delayCs: number): Uint8Array {
  const { width, height } = frames[0]!;
  const { colors, index } = palette(frames);
  const parts: Uint8Array[] = [];
  const push = (...bytes: number[]) => parts.push(new Uint8Array(bytes));
  parts.push(new TextEncoder().encode("GIF89a"));
  push(width & 255, width >> 8, height & 255, height >> 8, 0xf7, 0, 0);
  for (const [r, g, b] of colors) push(r, g, b);
  // Loop forever.
  push(0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0);
  for (const frame of frames) {
    push(0x21, 0xf9, 4, 0x09, delayCs & 255, delayCs >> 8, 0, 0);
    push(0x2c, 0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8, 0);
    const indices = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      indices[i] = frame.data[i * 4 + 3]! <= 10 ? 0 : index(frame.data[i * 4]!, frame.data[i * 4 + 1]!, frame.data[i * 4 + 2]!);
    }
    const compressed = lzw(indices);
    push(8);
    for (let i = 0; i < compressed.length; i += 255) {
      const block = compressed.subarray(i, i + 255);
      push(block.length);
      parts.push(block);
    }
    push(0);
  }
  push(0x3b);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

export async function localGif(studio: Studio, projectId: string, baseRevisionId: string, kind: LocalGifKind): Promise<Uint8Array> {
  const revision = getRevision(studio.db, projectId, baseRevisionId);
  const file = revision.files.find((f) => f.role === "view") ?? revision.files[0];
  if (!file) throw new DomainFailure("validation_failed", tx("Base aprovada sem imagem", "Approved base has no image"));
  const img = decodePng(new Uint8Array(await studio.blobs.read(file.sha256)));
  const boxes = poseBoxes(img);
  if (boxes.length === 0) throw new DomainFailure("validation_failed", tx("Nenhuma pose encontrada na folha", "No pose found in the sheet"));
  // Sheet order: standing, walking, running, sitting. Fall back gracefully.
  const wanted = kind === "walking" ? 1 : 2;
  const box = boxes[Math.min(wanted, boxes.length - 1)]!;
  const { frames, delayCs } = gifFrames(crop(img, box), kind);
  return encodeGif(frames, delayCs);
}
