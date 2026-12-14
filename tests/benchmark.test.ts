import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatBenchmarkReport, runBenchmark } from "../src/benchmark.js";
import type { OcrEngine } from "../src/types.js";
import {
  buildSyntheticPromptPayQr,
  KBZPAY_HAPPY_TEXT,
  makeOcrResult,
  PROMPTPAY_HAPPY_TEXT,
} from "./fixtures/ocr-fixtures.js";
import { generatePlainImageBuffer, generateSyntheticSlipImageWithQr } from "./qr-helper.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("Local benchmark runner", () => {
  it("evaluates per-field accuracy, latency, confidence, mismatches, and warnings over a folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sea-slip-bench-"));
    tempDirs.push(dir);

    const qrPayload = buildSyntheticPromptPayQr({
      amount: "250.50",
      merchantName: "DEMO COFFEE SHOP",
      ref: "PPREF20261214001",
    });

    // Sample 1: KBZPay slip with matching ground truth
    const kbzImg = await generatePlainImageBuffer(400, 700);
    await writeFile(join(dir, "01-kbz.png"), kbzImg);
    await writeFile(
      join(dir, "01-kbz.json"),
      JSON.stringify({
        provider: "kbzpay",
        transactionId: "01003568123456789012",
        amount: 50000,
        currency: "MMK",
        timestamp: "2026-12-14T10:35:22+06:30",
        qrPayload: null,
      }),
    );

    // Sample 2: PromptPay slip with QR + intentional amount mismatch in ground truth
    const ppImg = await generateSyntheticSlipImageWithQr(qrPayload);
    await writeFile(join(dir, "02-promptpay.png"), ppImg);
    await writeFile(
      join(dir, "02-promptpay.json"),
      JSON.stringify({
        provider: "promptpay",
        transactionId: "PPREF20261214001",
        amount: 999.99, // intentional mismatch to verify reporting
        currency: "THB",
        timestamp: "2026-12-14T07:30:00Z", // equivalent UTC instant to 14:30+07:00
        qrPayload,
      }),
    );

    // Sample 3: Unlabeled image (no .json) that produces warnings
    const unlabeledImg = await generatePlainImageBuffer(300, 500);
    await writeFile(join(dir, "03-unlabeled.png"), unlabeledImg);

    const responses = [
      makeOcrResult(KBZPAY_HAPPY_TEXT, 0.94),
      makeOcrResult(PROMPTPAY_HAPPY_TEXT, 0.91),
      makeOcrResult("KBZPay\nTransfer To: Only Receiver", 0.5),
    ];
    let callIdx = 0;
    const mockEngine: OcrEngine = {
      name: "bench-mock",
      async recognize() {
        const res = responses[callIdx] ?? makeOcrResult("", 0.5);
        callIdx++;
        return res;
      },
    };

    const summary = await runBenchmark(dir, {
      ocrEngine: mockEngine,
      parseOptions: { langs: ["eng", "mya", "tha"] },
    });

    expect(summary.totalImages).toBe(3);
    expect(summary.succeededImages).toBe(3);
    expect(summary.failedImages).toBe(0);
    expect(summary.groundTruthCount).toBe(2);
    expect(summary.avgLatencyMs).toBeGreaterThanOrEqual(0);
    expect(summary.p95LatencyMs).toBeGreaterThanOrEqual(summary.avgLatencyMs > 0 ? 0 : 0);
    expect(summary.avgConfidence).toBeGreaterThan(0);

    // Accuracy checks
    expect(summary.fieldAccuracy.provider).toEqual({
      field: "provider",
      matched: 2,
      evaluated: 2,
      accuracy: 1,
    });
    expect(summary.fieldAccuracy.transactionId.accuracy).toBe(1);
    expect(summary.fieldAccuracy.currency.accuracy).toBe(1);
    expect(summary.fieldAccuracy.timestamp.accuracy).toBe(1);
    expect(summary.fieldAccuracy.qrPayload.accuracy).toBe(1);
    expect(summary.fieldAccuracy.amount).toEqual({
      field: "amount",
      matched: 1,
      evaluated: 2,
      accuracy: 0.5,
    });

    // Mismatches & warnings
    expect(summary.mismatches).toHaveLength(1);
    expect(summary.mismatches[0]).toEqual({
      file: "02-promptpay.png",
      field: "amount",
      expected: 999.99,
      actual: 250.5,
    });
    expect(summary.filesWithWarnings).toHaveLength(1);
    expect(summary.filesWithWarnings[0]?.file).toBe("03-unlabeled.png");

    // Report formatting
    const report = formatBenchmarkReport(summary);
    expect(report).toContain("Per-Field Accuracy:");
    expect(report).toContain("Mismatches (1):");
    expect(report).toContain("02-promptpay.png [amount]");
    expect(report).toContain("Warnings (1 files):");
  });
});
