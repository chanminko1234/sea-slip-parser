import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { preprocessImage } from "../src/preprocess/index.js";
import { generatePlainImageBuffer } from "./qr-helper.js";

describe("preprocessImage", () => {
  it("normalizes an image buffer to 1-channel grayscale PNG, avoids destructive threshold by default, and emits diagnostics", async () => {
    const input = await generatePlainImageBuffer(1000, 1600);
    const result = await preprocessImage(input, {
      grayscale: true,
      contrast: 1.1,
      sharpen: true,
      extractQrRegion: true,
      extractHeaderRegion: true,
    });

    expect(result.width).toBe(1000);
    expect(result.height).toBe(1600);
    expect(result.buffer.length).toBeGreaterThan(0);
    expect(result.qrRegionBuffer).toBeDefined();
    expect(result.headerRegionBuffer).toBeDefined();

    const meta = await sharp(result.buffer).metadata();
    expect(meta.format).toBe("png");
    expect(meta.channels).toBeLessThanOrEqual(2);

    expect(result.diagnostics.originalWidth).toBe(1000);
    expect(result.diagnostics.originalHeight).toBe(1600);
    expect(result.diagnostics.outputWidth).toBe(1000);
    expect(result.diagnostics.outputHeight).toBe(1600);
    expect(result.diagnostics.scaleFactor).toBe(1);
    expect(result.diagnostics.upscaled).toBe(false);
    expect(result.diagnostics.downscaled).toBe(false);
    expect(result.diagnostics.grayscale).toBe(true);
    expect(result.diagnostics.normalized).toBe(true);
    expect(result.diagnostics.sharpened).toBe(true);
    expect(result.diagnostics.thresholdApplied).toBe(false);
    expect(result.diagnostics.extractedRegions).toEqual(["qr", "header"]);
    expect(result.diagnostics.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("gently upscales small compressed screenshots toward minWidth while respecting maxUpscaleFactor", async () => {
    const smallSlip = await generatePlainImageBuffer(420, 840);
    const result = await preprocessImage(smallSlip, {
      minWidth: 1000,
      maxUpscaleFactor: 2.0,
      extractQrRegion: false,
    });

    // 420 * 2.0 = 840 (capped by maxUpscaleFactor instead of blowing up blindly)
    expect(result.width).toBe(840);
    expect(result.height).toBe(1680);
    expect(result.diagnostics.upscaled).toBe(true);
    expect(result.diagnostics.downscaled).toBe(false);
    expect(result.diagnostics.scaleFactor).toBe(2);
  });

  it("supports explicit targetWidth and respects maxWidth / maxHeight ceilings", async () => {
    const input = await generatePlainImageBuffer(600, 1200);
    const result = await preprocessImage(input, {
      targetWidth: 1200,
      maxWidth: 1800,
      maxHeight: 2000,
      extractQrRegion: false,
    });

    // 1200x2400 would exceed maxHeight=2000, so height ceiling caps it to 1000x2000
    expect(result.width).toBe(1000);
    expect(result.height).toBe(2000);
    expect(result.diagnostics.upscaled).toBe(true);
  });

  it("resizes down when image exceeds maxWidth", async () => {
    const input = await generatePlainImageBuffer(2400, 1200);
    const result = await preprocessImage(input, { maxWidth: 800, extractQrRegion: false });

    expect(result.width).toBe(800);
    expect(result.height).toBe(400);
    expect(result.diagnostics.downscaled).toBe(true);
    expect(result.diagnostics.upscaled).toBe(false);
  });

  it("supports normalized crop regions without unintended upscaling when minWidth is 0", async () => {
    const input = await generatePlainImageBuffer(500, 1000);
    const result = await preprocessImage(input, {
      cropRegion: { left: 0.1, top: 0.2, width: 0.5, height: 0.5, normalized: true },
      minWidth: 0,
      extractQrRegion: false,
    });

    expect(result.width).toBe(250);
    expect(result.height).toBe(500);
  });

  it("supports custom sharpen/normalize configs and optional denoise/threshold", async () => {
    const input = await generatePlainImageBuffer(800, 1000);
    const result = await preprocessImage(input, {
      minWidth: 0,
      normalize: { lower: 3, upper: 97 },
      sharpen: { sigma: 0.6, m1: 0.4, m2: 0.8 },
      denoise: true,
      threshold: 140,
      extractQrRegion: false,
    });

    expect(result.diagnostics.normalized).toBe(true);
    expect(result.diagnostics.sharpened).toBe(true);
    expect(result.diagnostics.denoised).toBe(true);
    expect(result.diagnostics.thresholdApplied).toBe(true);
  });

  it("throws on empty string path", async () => {
    await expect(preprocessImage("   ")).rejects.toThrow(TypeError);
  });
});
