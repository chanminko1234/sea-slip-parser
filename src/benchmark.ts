import { readdir, readFile } from "node:fs/promises";
import { extname, join, basename } from "node:path";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { createParser } from "./pipeline.js";
import { CurrencySchema } from "./schema.js";
import type { OcrEngine, ParsedSlip, ParseOptions } from "./types.js";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"]);

export const BENCHMARK_FIELDS = [
  "provider",
  "transactionId",
  "amount",
  "currency",
  "timestamp",
  "qrPayload",
] as const;

export type BenchmarkField = (typeof BENCHMARK_FIELDS)[number];

export const GroundTruthSchema = z
  .object({
    provider: z.string().min(1).optional(),
    transactionId: z.string().nullable().optional(),
    amount: z.number().finite().nonnegative().nullable().optional(),
    currency: CurrencySchema.optional(),
    timestamp: z.string().nullable().optional(),
    qrPayload: z.string().nullable().optional(),
  })
  .strict();

export type GroundTruth = z.infer<typeof GroundTruthSchema>;

export interface FieldMismatch {
  file: string;
  field: BenchmarkField;
  expected: string | number | null;
  actual: string | number | null;
}

export interface BenchmarkFileResult {
  file: string;
  durationMs: number;
  hasGroundTruth: boolean;
  parsed: ParsedSlip | null;
  error?: string;
  mismatches: FieldMismatch[];
  warnings: string[];
}

export interface FieldAccuracySummary {
  field: BenchmarkField;
  matched: number;
  evaluated: number;
  accuracy: number | null;
}

export interface BenchmarkSummary {
  directory: string;
  totalImages: number;
  succeededImages: number;
  failedImages: number;
  groundTruthCount: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  avgConfidence: number;
  fieldAccuracy: Record<BenchmarkField, FieldAccuracySummary>;
  mismatches: FieldMismatch[];
  filesWithWarnings: Array<{ file: string; warnings: string[] }>;
  results: BenchmarkFileResult[];
}

export interface BenchmarkOptions {
  parseOptions?: ParseOptions;
  ocrEngine?: OcrEngine;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function computePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedValues.length) - 1),
  );
  return sortedValues[idx] ?? 0;
}

function valuesMatch(
  field: BenchmarkField,
  expected: string | number | null,
  actual: string | number | null,
): boolean {
  if (expected === null || actual === null) {
    return expected === actual;
  }

  switch (field) {
    case "provider":
      return String(expected).trim().toLowerCase() === String(actual).trim().toLowerCase();
    case "amount": {
      if (typeof expected === "number" && typeof actual === "number") {
        return Math.abs(expected - actual) <= 0.005;
      }
      return expected === actual;
    }
    case "timestamp": {
      const expStr = String(expected).trim();
      const actStr = String(actual).trim();
      if (expStr === actStr) return true;
      const expMs = Date.parse(expStr);
      const actMs = Date.parse(actStr);
      if (!Number.isNaN(expMs) && !Number.isNaN(actMs)) {
        return expMs === actMs;
      }
      return false;
    }
    case "transactionId":
    case "currency":
    case "qrPayload":
      return String(expected).trim() === String(actual).trim();
  }
}

async function tryLoadGroundTruth(jsonPath: string): Promise<GroundTruth | null> {
  try {
    const raw = await readFile(jsonPath, "utf8");
    const parsedJson: unknown = JSON.parse(raw);
    return GroundTruthSchema.parse(parsedJson);
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code?: unknown }).code === "ENOENT"
    ) {
      return null;
    }
    throw new Error(
      `Invalid ground-truth JSON at ${jsonPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Runs a local accuracy and latency benchmark over a folder of slip images
 * paired with optional `<basename>.json` ground-truth files.
 */
export async function runBenchmark(
  directory: string,
  options: BenchmarkOptions = {},
): Promise<BenchmarkSummary> {
  const entries = await readdir(directory, { withFileTypes: true });
  const imageFiles = entries
    .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const fieldStats: Record<BenchmarkField, { matched: number; evaluated: number }> = {
    provider: { matched: 0, evaluated: 0 },
    transactionId: { matched: 0, evaluated: 0 },
    amount: { matched: 0, evaluated: 0 },
    currency: { matched: 0, evaluated: 0 },
    timestamp: { matched: 0, evaluated: 0 },
    qrPayload: { matched: 0, evaluated: 0 },
  };

  const results: BenchmarkFileResult[] = [];
  const allMismatches: FieldMismatch[] = [];
  const filesWithWarnings: Array<{ file: string; warnings: string[] }> = [];
  const latencies: number[] = [];
  const confidences: number[] = [];

  let succeededImages = 0;
  let failedImages = 0;
  let groundTruthCount = 0;

  const parser = createParser({
    ocrEngine: options.ocrEngine ?? options.parseOptions?.ocrEngine,
    defaultLangs: options.parseOptions?.langs,
    defaultPreprocess: options.parseOptions?.preprocess,
    defaultQr: options.parseOptions?.qr,
  });

  try {
    for (const file of imageFiles) {
      const imagePath = join(directory, file);
      const stem = basename(file, extname(file));
      const gtPath = join(directory, `${stem}.json`);

      const groundTruth = await tryLoadGroundTruth(gtPath);
      if (groundTruth) {
        groundTruthCount++;
      }

      const start = performance.now();
      let parsed: ParsedSlip | null = null;
      let errorMsg: string | undefined;

      try {
        parsed = await parser.parseSlip(imagePath, options.parseOptions);
        succeededImages++;
        confidences.push(parsed.confidence);
      } catch (err: unknown) {
        failedImages++;
        errorMsg = err instanceof Error ? err.message : String(err);
      }

      const durationMs = round2(performance.now() - start);
      latencies.push(durationMs);

      const fileMismatches: FieldMismatch[] = [];
      if (groundTruth) {
        for (const field of BENCHMARK_FIELDS) {
          const expected = groundTruth[field];
          if (expected === undefined) continue;

          fieldStats[field].evaluated++;
          const actual = parsed ? parsed[field] : null;
          if (parsed && valuesMatch(field, expected, actual)) {
            fieldStats[field].matched++;
          } else {
            const mismatch: FieldMismatch = {
              file,
              field,
              expected,
              actual,
            };
            fileMismatches.push(mismatch);
            allMismatches.push(mismatch);
          }
        }
      }

      const warnings = parsed ? parsed.warnings : errorMsg ? [`[PARSE_ERROR] ${errorMsg}`] : [];
      if (warnings.length > 0) {
        filesWithWarnings.push({ file, warnings });
      }

      results.push({
        file,
        durationMs,
        hasGroundTruth: groundTruth !== null,
        parsed,
        ...(errorMsg ? { error: errorMsg } : {}),
        mismatches: fileMismatches,
        warnings,
      });
    }
  } finally {
    await parser.terminate();
  }

  const sortedLatencies = [...latencies].sort((a, b) => a - b);
  const avgLatencyMs =
    latencies.length > 0
      ? round2(latencies.reduce((sum, v) => sum + v, 0) / latencies.length)
      : 0;
  const p95LatencyMs = round2(computePercentile(sortedLatencies, 95));
  const avgConfidence =
    confidences.length > 0
      ? Number((confidences.reduce((sum, v) => sum + v, 0) / confidences.length).toFixed(4))
      : 0;

  const fieldAccuracy = {} as Record<BenchmarkField, FieldAccuracySummary>;
  for (const field of BENCHMARK_FIELDS) {
    const { matched, evaluated } = fieldStats[field];
    fieldAccuracy[field] = {
      field,
      matched,
      evaluated,
      accuracy: evaluated > 0 ? Number((matched / evaluated).toFixed(4)) : null,
    };
  }

  return {
    directory,
    totalImages: imageFiles.length,
    succeededImages,
    failedImages,
    groundTruthCount,
    avgLatencyMs,
    p95LatencyMs,
    avgConfidence,
    fieldAccuracy,
    mismatches: allMismatches,
    filesWithWarnings,
    results,
  };
}

/**
 * Formats a BenchmarkSummary as a readable terminal table.
 */
export function formatBenchmarkReport(summary: BenchmarkSummary): string {
  const lines: string[] = [];

  lines.push(`Benchmark Summary (${summary.directory})`);
  lines.push("=".repeat(64));
  lines.push(
    `Images: ${summary.totalImages} total (${summary.succeededImages} ok, ${summary.failedImages} failed) | Ground-truth paired: ${summary.groundTruthCount}`,
  );
  lines.push(
    `Latency: avg ${summary.avgLatencyMs.toFixed(1)} ms | p95 ${summary.p95LatencyMs.toFixed(1)} ms | Avg Confidence: ${(summary.avgConfidence * 100).toFixed(1)}%`,
  );

  lines.push("", "Per-Field Accuracy:");
  lines.push("  Field           Matched / Evaluated   Accuracy");
  lines.push("  --------------  -------------------   --------");

  for (const field of BENCHMARK_FIELDS) {
    const stat = summary.fieldAccuracy[field];
    const ratio = `${stat.matched} / ${stat.evaluated}`;
    const pct = stat.accuracy !== null ? `${(stat.accuracy * 100).toFixed(1)}%` : "n/a";
    lines.push(`  ${field.padEnd(14)}  ${ratio.padEnd(19)}   ${pct}`);
  }

  if (summary.mismatches.length > 0) {
    lines.push("", `Mismatches (${summary.mismatches.length}):`);
    for (const m of summary.mismatches) {
      lines.push(
        `  - ${m.file} [${m.field}]: expected=${JSON.stringify(m.expected)} actual=${JSON.stringify(m.actual)}`,
      );
    }
  } else if (summary.groundTruthCount > 0) {
    lines.push("", "Mismatches: none");
  }

  if (summary.filesWithWarnings.length > 0) {
    lines.push("", `Warnings (${summary.filesWithWarnings.length} files):`);
    for (const item of summary.filesWithWarnings) {
      lines.push(`  - ${item.file}:`);
      for (const w of item.warnings) {
        lines.push(`      ${w}`);
      }
    }
  }

  return lines.join("\n");
}
