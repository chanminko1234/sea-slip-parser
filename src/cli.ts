import { parseArgs } from "node:util";
import { formatBenchmarkReport, runBenchmark } from "./benchmark.js";
import { createParser } from "./pipeline.js";
import type { ParsedSlip, PreprocessOptions, QrDecodeStrategy } from "./types.js";

const VERSION = "0.2.0";

const HELP_TEXT = `
sea-slip-parser v${VERSION}
Offline-first Southeast Asia payment slip & receipt parser

Usage:
  sea-slip-parser <image-path> [options]
  sea-slip-parser benchmark <dir> [options]
  SEA_SLIP_SAMPLE_PATH=./local-slip.png sea-slip-parser [options]

Commands:
  benchmark <dir>         Evaluate accuracy, latency, and warnings against a local folder
                          of slip images paired with optional <basename>.json ground truth

Options:
  --provider <name>       Provider parser: auto | kbzpay | wavepay | cbpay | ayapay |
                          promptpay | kplus | scbeasy | unknown (default: auto)
  --langs <codes>         OCR languages separated by '+' or ',' (default: eng)
                          Example: --langs eng+mya+tha
  --min-width <px>        Minimum width for upscaling small screenshots (default: 1000, 0 disables)
  --max-width <px>        Maximum width ceiling for downscaling large screenshots (default: 1800)
  --target-width <px>     Explicit target width in pixels (overrides min-width)
  --qr-strategy <mode>    QR pass strategy: auto | full_only | regions_only (default: auto)
  --json                  Output strictly formatted JSON
  --debug                 Include raw OCR text, preprocess & QR pass timings, and diagnostics
  --no-qr                 Skip QR code decoding
  -h, --help              Show this help message
  -v, --version           Show CLI version
`.trim();

function parsePositiveIntFlag(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid value for ${flagName}: "${raw}". Expected a non-negative integer.`);
  }
  return parsed;
}

function parseQrStrategy(raw: string | undefined): QrDecodeStrategy | undefined {
  if (!raw) return undefined;
  if (raw === "auto" || raw === "full_only" || raw === "regions_only") {
    return raw;
  }
  throw new Error(
    `Invalid value for --qr-strategy: "${raw}". Expected "auto", "full_only", or "regions_only".`,
  );
}

function formatHumanOutput(result: ParsedSlip): string {
  const rows: Array<[string, string]> = [
    ["Provider", result.provider],
    ["Document Type", result.documentType],
    ["Transaction ID", result.transactionId ?? "-"],
    [
      "Amount",
      result.amount !== null
        ? `${result.amount.toLocaleString("en-US")}${result.currency ? ` ${result.currency}` : ""}`
        : "-",
    ],
    ["Sender", result.senderName ?? "-"],
    ["Receiver", result.receiverName ?? "-"],
    ["Timestamp", result.timestamp ?? "-"],
    [
      "QR Payload",
      result.qrPayload
        ? `${result.qrPayload.slice(0, 64)}${result.qrPayload.length > 64 ? "..." : ""}`
        : "-",
    ],
    ["Confidence", `${(result.confidence * 100).toFixed(1)}%`],
  ];

  const padWidth = Math.max(...rows.map(([k]) => k.length)) + 2;
  const lines = rows.map(([key, val]) => `${(key + ":").padEnd(padWidth)}${val}`);

  if (result.warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const warning of result.warnings) {
      lines.push(`  - ${warning}`);
    }
  }

  if (result.diagnostics) {
    lines.push("", "Diagnostics:");
    lines.push(`  OCR Engine: ${result.diagnostics.ocrEngine ?? "unknown"}`);
    lines.push(`  OCR Confidence: ${(result.diagnostics.ocrConfidence * 100).toFixed(1)}%`);
    lines.push(
      `  Provider Detection Score: ${(result.diagnostics.detectedProviderScore * 100).toFixed(1)}%`,
    );
    if (result.diagnostics.processingTimeMs !== undefined) {
      lines.push(`  Total Processing Time: ${result.diagnostics.processingTimeMs} ms`);
    }
    if (result.diagnostics.ocrDurationMs !== undefined) {
      lines.push(`  OCR Duration: ${result.diagnostics.ocrDurationMs} ms`);
    }
    if (result.diagnostics.preprocess) {
      const p = result.diagnostics.preprocess;
      lines.push(
        `  Preprocess: ${p.originalWidth}x${p.originalHeight} -> ${p.outputWidth}x${p.outputHeight} (scale ${p.scaleFactor}x, ${p.durationMs} ms)`,
      );
    }
    if (result.diagnostics.qr) {
      const q = result.diagnostics.qr;
      lines.push(
        `  QR Decode: strategy=${q.strategy}, matched=${q.matchedPass ?? "none"}, passes=${q.passesAttempted}, ${q.totalDurationMs} ms`,
      );
    }
    lines.push("  Raw OCR Text:", "---", result.diagnostics.rawText, "---");
  }

  return lines.join("\n");
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      provider: { type: "string", default: "auto" },
      langs: { type: "string", default: "eng" },
      "min-width": { type: "string" },
      "max-width": { type: "string" },
      "target-width": { type: "string" },
      "qr-strategy": { type: "string" },
      json: { type: "boolean", default: false },
      debug: { type: "boolean", default: false },
      "no-qr": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });

  if (values.help) {
    console.log(HELP_TEXT);
    return;
  }

  if (values.version) {
    console.log(VERSION);
    return;
  }

  const langs = values.langs
    .split(/[+,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const resolvedLangs = langs.length > 0 ? langs : ["eng"];

  const preprocess: PreprocessOptions = {};
  const minWidth = parsePositiveIntFlag(values["min-width"], "--min-width");
  const maxWidth = parsePositiveIntFlag(values["max-width"], "--max-width");
  const targetWidth = parsePositiveIntFlag(values["target-width"], "--target-width");
  if (minWidth !== undefined) preprocess.minWidth = minWidth;
  if (maxWidth !== undefined) preprocess.maxWidth = maxWidth;
  if (targetWidth !== undefined) preprocess.targetWidth = targetWidth;

  const qrStrategy = parseQrStrategy(values["qr-strategy"]);

  // Subcommand: sea-slip-parser benchmark <dir>
  if (positionals[0] === "benchmark") {
    const targetDir = positionals[1] ?? "local-samples";
    const summary = await runBenchmark(targetDir, {
      parseOptions: {
        provider: values.provider,
        langs: resolvedLangs,
        preprocess,
        ...(qrStrategy ? { qr: { strategy: qrStrategy } } : {}),
        debug: values.debug,
        skipQr: values["no-qr"],
      },
    });

    if (values.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(formatBenchmarkReport(summary));
    }
    return;
  }

  const imagePath = positionals[0] ?? process.env["SEA_SLIP_SAMPLE_PATH"];
  if (!imagePath) {
    console.error("Error: Missing <image-path> argument (or SEA_SLIP_SAMPLE_PATH env var).\n");
    console.error(HELP_TEXT);
    process.exitCode = 1;
    return;
  }

  const parser = createParser({ defaultLangs: resolvedLangs });

  try {
    const result = await parser.parseSlip(imagePath, {
      provider: values.provider,
      langs: resolvedLangs,
      preprocess,
      ...(qrStrategy ? { qr: { strategy: qrStrategy } } : {}),
      debug: values.debug,
      skipQr: values["no-qr"],
    });

    if (values.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatHumanOutput(result));
    }
  } finally {
    await parser.terminate();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
