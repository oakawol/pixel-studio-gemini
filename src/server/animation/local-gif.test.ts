import { describe, expect, it } from "vitest";
import { createImage, fillRect } from "@/lib/media/png";
import { encodeGif, gifFrames, poseBoxes } from "./local-gif";

function sheet() {
  const img = createImage(256, 256);
  // standing, walking, running, sitting poses in a row
  fillRect(img, 10, 60, 40, 120, [40, 160, 60, 255]);
  fillRect(img, 70, 70, 40, 110, [200, 60, 60, 255]);
  fillRect(img, 130, 80, 55, 100, [60, 60, 220, 255]);
  fillRect(img, 200, 110, 45, 70, [220, 180, 40, 255]);
  return img;
}

describe("local gif from sheet", () => {
  it("finds four poses left to right", () => {
    const boxes = poseBoxes(sheet());
    expect(boxes).toHaveLength(4);
    expect(boxes.map((b) => b.x0)).toEqual([10, 70, 130, 200]);
  });

  it("encodes a looping multi frame gif", () => {
    const { frames, delayCs } = gifFrames(sheet(), "running");
    const gif = encodeGif(frames, delayCs);
    expect(new TextDecoder().decode(gif.subarray(0, 6))).toBe("GIF89a");
    expect(gif[gif.length - 1]).toBe(0x3b);
    const text = Buffer.from(gif).toString("latin1");
    expect(text).toContain("NETSCAPE2.0");
    // one graphic control extension per frame
    let count = 0;
    for (let i = 0; i + 2 < gif.length; i++) if (gif[i] === 0x21 && gif[i + 1] === 0xf9) count++;
    expect(count).toBeGreaterThanOrEqual(frames.length);
  });
});
