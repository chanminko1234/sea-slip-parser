import { describe, expect, it } from "vitest";
import { decodeQrFromImage, decodeQrWithDiagnostics, parseEmvCoQr } from "../src/qr/index.js";
import {
  buildSyntheticPromptPayQr,
  buildSyntheticThaiSlipVerifyQr,
} from "./fixtures/ocr-fixtures.js";
import {
  generatePlainImageBuffer,
  generateQrPngBuffer,
  generateSyntheticSlipImageWithQr,
} from "./qr-helper.js";

describe("QR decoder & EMVCo parser", () => {
  it("decodes a generated PromptPay EMVCo QR PNG and validates CRC16", async () => {
    const payload = buildSyntheticPromptPayQr({
      promptPayId: "0066810000000",
      amount: "250.50",
      merchantName: "DEMO COFFEE SHOP",
      ref: "PPREF20261214001",
    });
    const png = await generateQrPngBuffer(payload);

    const decoded = await decodeQrFromImage(png);
    expect(decoded).not.toBeNull();
    expect(decoded?.rawPayload).toBe(payload);
    expect(decoded?.format).toBe("emvco");
    expect(decoded?.matchedPass).toBe("full_frame");
    expect(decoded?.emvco?.isPromptPay).toBe(true);
    expect(decoded?.emvco?.crcValid).toBe(true);
    expect(decoded?.emvco?.amount).toBe(250.5);
    expect(decoded?.emvco?.currency).toBe("THB");
    expect(decoded?.emvco?.merchantName).toBe("DEMO COFFEE SHOP");
    expect(decoded?.emvco?.transactionRef).toBe("PPREF20261214001");
  });

  it("decodes a generated Thai Bank Slip Verification Mini-QR in lower-right slip area with pass diagnostics", async () => {
    const payload = buildSyntheticThaiSlipVerifyQr("004", "016348143022BOR00123");
    const png = await generateSyntheticSlipImageWithQr(payload, {
      canvasWidth: 600,
      canvasHeight: 1000,
      qrWidth: 220,
      qrLeft: 340,
      qrTop: 720,
    });

    const outcome = await decodeQrWithDiagnostics(png, { strategy: "regions_only" });
    expect(outcome.result).not.toBeNull();
    expect(outcome.result?.format).toBe("emvco");
    expect(outcome.result?.emvco?.isPromptPay).toBe(true);
    expect(outcome.result?.emvco?.isThaiSlipVerify).toBe(true);
    expect(outcome.result?.emvco?.bankCode).toBe("004");
    expect(outcome.result?.emvco?.transactionRef).toBe("016348143022BOR00123");
    expect(outcome.result?.emvco?.crcValid).toBe(true);

    expect(outcome.diagnostics.strategy).toBe("regions_only");
    expect(outcome.diagnostics.matchedPass).toBe("lower_half");
    expect(outcome.diagnostics.passesAttempted).toBe(1);
    expect(outcome.diagnostics.totalDurationMs).toBeGreaterThanOrEqual(0);
    expect(outcome.diagnostics.passes[0]?.matched).toBe(true);
  });

  it("decodes a QR placed in the center slip region via targeted center pass", async () => {
    const payload = buildSyntheticPromptPayQr({ ref: "CENTERREF001" });
    const png = await generateSyntheticSlipImageWithQr(payload, {
      canvasWidth: 800,
      canvasHeight: 1400,
      qrWidth: 260,
      qrLeft: 270,
      qrTop: 420,
    });

    const outcome = await decodeQrWithDiagnostics(png, {
      strategy: "regions_only",
      enhanceFallback: false,
    });

    expect(outcome.result?.emvco?.transactionRef).toBe("CENTERREF001");
    expect(outcome.diagnostics.matchedPass).toBe("center");
    expect(outcome.diagnostics.passesAttempted).toBeGreaterThanOrEqual(2);
  });

  it("decodes a low-contrast mini-QR using contrast-enhanced fallback passes", async () => {
    const payload = buildSyntheticThaiSlipVerifyQr("014", "LOWCONTRASTREF99");
    const png = await generateSyntheticSlipImageWithQr(payload, {
      canvasWidth: 900,
      canvasHeight: 1600,
      qrWidth: 190,
      qrLeft: 650,
      qrTop: 1320,
      lowContrast: true,
    });

    const outcome = await decodeQrWithDiagnostics(png, {
      strategy: "auto",
      enhanceFallback: true,
    });

    expect(outcome.result).not.toBeNull();
    expect(outcome.result?.emvco?.transactionRef).toBe("LOWCONTRASTREF99");
    expect(outcome.diagnostics.matchedPass).toBeTruthy();
    expect(outcome.diagnostics.passesAttempted).toBeGreaterThanOrEqual(1);
  });

  it("flags invalid CRC16 checksum in EMVCo payload", () => {
    const valid = buildSyntheticPromptPayQr();
    const corrupted = valid.slice(0, -4) + "0000";
    const parsed = parseEmvCoQr(corrupted);

    expect(parsed).not.toBeNull();
    expect(parsed?.crcValid).toBe(false);
  });

  it("records all attempted passes when image contains no QR code", async () => {
    const blank = await generatePlainImageBuffer(300, 500);
    const outcome = await decodeQrWithDiagnostics(blank, {
      strategy: "auto",
      enhanceFallback: true,
    });

    expect(outcome.result).toBeNull();
    expect(outcome.diagnostics.attempted).toBe(true);
    expect(outcome.diagnostics.matchedPass).toBeNull();
    expect(outcome.diagnostics.passesAttempted).toBe(8);
    expect(outcome.diagnostics.passes.every((p) => !p.matched)).toBe(true);
  });
});
