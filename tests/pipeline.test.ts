import { describe, expect, it } from "vitest";
import { createParser, parseSlip, type OcrEngine } from "../src/index.js";
import {
  buildSyntheticPromptPayQr,
  KBZPAY_HAPPY_TEXT,
  makeOcrResult,
  PROMPTPAY_HAPPY_TEXT,
} from "./fixtures/ocr-fixtures.js";
import { generatePlainImageBuffer, generateSyntheticSlipImageWithQr } from "./qr-helper.js";

function createMockEngine(text: string, confidence = 0.93): OcrEngine {
  return {
    name: "mock-test-engine",
    async recognize(_image, langs) {
      return {
        ...makeOcrResult(text, confidence),
        engine: "mock-test-engine",
        languages: langs,
      };
    },
  };
}

describe("Full pipeline (parseSlip & createParser)", () => {
  it("runs preprocess -> multi-pass QR decode -> OCR -> PromptPay parser -> Zod validation with rich diagnostics", async () => {
    const qrPayload = buildSyntheticPromptPayQr({
      amount: "250.50",
      merchantName: "DEMO COFFEE SHOP",
      ref: "PPREF20261214001",
    });
    const slipImage = await generateSyntheticSlipImageWithQr(qrPayload);

    const parser = createParser({
      ocrEngine: createMockEngine(PROMPTPAY_HAPPY_TEXT, 0.91),
      defaultLangs: ["eng", "tha"],
    });

    const result = await parser.parseSlip(slipImage, { debug: true });

    expect(result.provider).toBe("promptpay");
    expect(result.transactionId).toBe("PPREF20261214001");
    expect(result.amount).toBe(250.5);
    expect(result.currency).toBe("THB");
    expect(result.qrPayload).toBe(qrPayload);
    expect(result.diagnostics).toBeDefined();
    expect(result.diagnostics?.ocrEngine).toBe("mock-test-engine");
    expect(result.diagnostics?.qrFormat).toBe("emvco");
    expect(result.diagnostics?.emvco?.crcValid).toBe(true);
    expect(result.diagnostics?.processingTimeMs).toBeGreaterThanOrEqual(0);
    expect(result.diagnostics?.ocrDurationMs).toBeGreaterThanOrEqual(0);

    // Preprocess diagnostics
    expect(result.diagnostics?.preprocess).toBeDefined();
    expect(result.diagnostics?.preprocess?.originalWidth).toBe(600);
    expect(result.diagnostics?.preprocess?.outputWidth).toBe(1000);
    expect(result.diagnostics?.preprocess?.upscaled).toBe(true);
    expect(result.diagnostics?.preprocess?.thresholdApplied).toBe(false);
    expect(result.diagnostics?.preprocess?.durationMs).toBeGreaterThanOrEqual(0);

    // QR pass diagnostics
    expect(result.diagnostics?.qr).toBeDefined();
    expect(result.diagnostics?.qr?.attempted).toBe(true);
    expect(result.diagnostics?.qr?.strategy).toBe("auto");
    expect(result.diagnostics?.qr?.matchedPass).toBeTruthy();
    expect(result.diagnostics?.qr?.passesAttempted).toBeGreaterThanOrEqual(1);
    expect(result.diagnostics?.qr?.totalDurationMs).toBeGreaterThanOrEqual(0);
  });

  it("records skipped QR diagnostics when skipQr is true", async () => {
    const img = await generatePlainImageBuffer(500, 900);
    const result = await parseSlip(img, {
      provider: "kbzpay",
      skipQr: true,
      debug: true,
      ocrEngine: createMockEngine(KBZPAY_HAPPY_TEXT, 0.95),
    });

    expect(result.diagnostics?.qr?.attempted).toBe(false);
    expect(result.diagnostics?.qr?.strategy).toBe("skipped");
    expect(result.diagnostics?.qr?.passesAttempted).toBe(0);
  });

  it("supports top-level parseSlip() with custom ocrEngine override", async () => {
    const img = await generatePlainImageBuffer(400, 700);
    const result = await parseSlip(img, {
      provider: "kbzpay",
      ocrEngine: createMockEngine(KBZPAY_HAPPY_TEXT, 0.95),
    });

    expect(result.provider).toBe("kbzpay");
    expect(result.amount).toBe(50000);
    expect(result.currency).toBe("MMK");
    expect(result.diagnostics).toBeUndefined();
  });

  it("throws a clear error when an unknown provider is explicitly requested", async () => {
    const img = await generatePlainImageBuffer(200, 200);
    await expect(
      parseSlip(img, {
        provider: "nonexistent-provider",
        ocrEngine: createMockEngine(KBZPAY_HAPPY_TEXT),
      }),
    ).rejects.toThrow(/Unknown provider "nonexistent-provider"/);
  });
});
