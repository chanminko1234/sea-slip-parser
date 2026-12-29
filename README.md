# @chanminko/sea-slip-parser

[![CI](https://github.com/chanminko1234/sea-slip-parser/actions/workflows/ci.yml/badge.svg)](https://github.com/chanminko1234/sea-slip-parser/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40chanminko%2Fsea-slip-parser.svg)](https://www.npmjs.com/package/@chanminko/sea-slip-parser)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

Offline-first Southeast Asia payment slip and receipt parser library + CLI in strict TypeScript (Node.js 20+, ESM).

Parse screenshots from **KBZPay**, **WavePay**, **CB Pay**, **AYA Pay**, **Thai PromptPay**, **K PLUS (Kasikornbank)**, **SCB EASY**, and basic retail receipts locally without cloud API calls, returning strictly validated JSON output via Zod with calibrated confidence scores, structured warnings, and optional raw diagnostics.

## Features

- **Local & Offline-First**: Uses `sharp`, `jsqr`, and `tesseract.js` (or native system `tesseract` via `NativeTesseractEngine`) locally — no cloud OCR API keys or third-party data exfiltration.
- **SEA-Script-Safe Preprocessing**: Normalizes orientation, gently scales compressed mobile screenshots (`minWidth`/`maxWidth`), and applies mild contrast/sharpening that preserves thin Myanmar (`mya`) and Thai (`tha`) diacritics/vowels instead of over-thresholding.
- **Multi-Pass QR + EMVCo Parser**: Runs full-frame, targeted slip-region (`lower_half`, `lower_right`, `lower_left`, `center`), and contrast-enhanced QR passes, parsing EMVCo Merchant-Presented QR (Thai PromptPay) and Thai Bank Slip Verification Mini-QR payloads with CRC16-CCITT checksum verification.
- **Pluggable OCR Engine**: Clean `OcrEngine` interface (`recognize(image, langs)`) with built-in `TesseractJsEngine` (zero native setup) and `NativeTesseractEngine` (higher-throughput server deployments using system `tesseract`).
- **Modular Provider Parsers**: Built-in auto-detection and parsers for `kbzpay`, `wavepay`, `cbpay`, `ayapay`, `promptpay`, `kplus`, `scbeasy`, and fallback `unknown` / retail receipts, plus `registerParser(parser)` for custom providers. Handles Myanmar (`၀-၉`) and Thai (`๐-٩`) digits, multiline label-to-value layouts, noisy OCR lookalikes, and Thai Buddhist Era (`BE`) dates.
- **Batch Processing**: `parseBatch(inputs, { concurrency, onProgress })` with bounded concurrency and per-item error isolation.
- **Strict Zod Validation**: Every parsed result is validated against `ParsedSlipSchema`.

## Installation

Requires **Node.js 20+**.

```bash
npm install @chanminko/sea-slip-parser
```

## SDK Usage

### Quick Start

```ts
import { parseSlip } from "@chanminko/sea-slip-parser";

const result = await parseSlip("./slip.png", {
  provider: "auto",
  langs: ["eng", "mya", "tha"],
  debug: true,
});

console.log(result);
```

### Reusable Parser Instance & Custom OCR Engine

```ts
import {
  createParser,
  TesseractJsEngine,
  type OcrEngine,
} from "@chanminko/sea-slip-parser";

// Option A: Built-in TesseractJsEngine with local pre-downloaded traineddata
const offlineEngine = new TesseractJsEngine({
  langPath: "./traineddata",
  cachePath: "./.tesseract-cache",
});

// Option B: Bring your own native/custom OCR engine
const customEngine: OcrEngine = {
  name: "my-native-ocr",
  async recognize(imageBuffer, langs) {
    return {
      text: "...",
      lines: [],
      words: [],
      confidence: 0.95,
      engine: "my-native-ocr",
      languages: langs,
    };
  },
};

const parser = createParser({
  ocrEngine: customEngine, // or offlineEngine
  defaultLangs: ["eng", "mya"],
  defaultPreprocess: { minWidth: 1000, maxWidth: 1800 },
  defaultQr: { strategy: "auto" },
});

const result = await parser.parseSlip("./slip.png");
await parser.terminate();
```

### High-Throughput Native Tesseract Engine (`NativeTesseractEngine`)

For higher-throughput servers or batch workloads where system `tesseract` (`tesseract-ocr`) is installed, prefer `NativeTesseractEngine` over `TesseractJsEngine` (WASM) for faster execution and lower memory overhead:

```ts
import { createParser, NativeTesseractEngine } from "@chanminko/sea-slip-parser";

const parser = createParser({
  ocrEngine: new NativeTesseractEngine({
    binaryPath: "tesseract", // or absolute path
    psm: 6,
    oem: 1,
    timeoutMs: 15_000,
  }),
  defaultLangs: ["eng", "mya", "tha"],
});

const result = await parser.parseSlip("./slip.png");
```

### Batch Processing (`parseBatch`)

Process multiple slips with bounded concurrency, per-item error isolation, and progress callbacks:

```ts
import { parseBatch } from "@chanminko/sea-slip-parser";

const results = await parseBatch(["./slip-1.png", "./slip-2.png", "./slip-3.png"], {
  langs: ["eng", "mya", "tha"],
  concurrency: 2,
  onProgress({ completed, total, item }) {
    console.log(`[${completed}/${total}] ok=${item.ok} (${item.durationMs}ms)`);
  },
});
```

### Registering a Custom Provider Parser

```ts
import { registerParser, type ProviderParser } from "@chanminko/sea-slip-parser";

const ayaPayParser: ProviderParser = {
  name: "ayapay",
  priority: 100,
  detect(ctx) {
    return /\bAYA\s*Pay\b/i.test(ctx.normalizedText) ? 0.9 : 0;
  },
  parse(ctx) {
    return {
      provider: "ayapay",
      documentType: "payment_slip",
      transactionId: null,
      amount: null,
      currency: "MMK",
      senderName: null,
      receiverName: null,
      timestamp: null,
      qrPayload: ctx.qr?.rawPayload ?? null,
      confidence: Number((ctx.ocr.confidence * 0.5).toFixed(4)),
      warnings: ["[CUSTOM_PARSER] Example custom provider parser"],
    };
  },
};

registerParser(ayaPayParser);
```

## CLI Usage

```bash
# Parse a single slip image
npx sea-slip-parser ./slip.png --provider auto --langs eng+mya+tha --json --debug

# Or pass the image path via environment variable
SEA_SLIP_SAMPLE_PATH=./slip.png npx sea-slip-parser --langs eng+mya+tha --json
```

### CLI Options

| Flag | Description | Default |
| --- | --- | --- |
| `--provider` | `auto`, `kbzpay`, `wavepay`, `cbpay`, `ayapay`, `promptpay`, `kplus`, `scbeasy`, or `unknown` | `auto` |
| `--langs` | OCR language codes separated by `+` or `,` (e.g. `eng+mya+tha`) | `eng` |
| `--min-width` | Minimum width for gently upscaling small screenshots (`0` disables) | `1000` |
| `--max-width` | Maximum width ceiling for downscaling large screenshots | `1800` |
| `--target-width` | Explicit target width in pixels (overrides `--min-width`) | — |
| `--qr-strategy` | QR decoding pass strategy: `auto`, `full_only`, `regions_only` | `auto` |
| `--json` | Emit strict JSON output | `false` |
| `--debug` | Include raw OCR text, preprocess/QR pass timings, and diagnostics | `false` |
| `--no-qr` | Skip QR code decoding | `false` |
| `-h`, `--help` | Show CLI help message | — |
| `-v`, `--version` | Show CLI version | — |

## Offline Behavior & Traineddata Caching

- All image preprocessing (`sharp`), QR decoding (`jsqr`), and OCR (`tesseract.js`) execute locally in your Node.js process. No slip image or extracted text is sent to any external API.
- **First-run `tesseract.js` traineddata**: By default, `tesseract.js` downloads and caches `.traineddata` language models (`eng`, `mya`, `tha`) on first run. Subsequent runs reuse the cached files offline.
- **Air-gapped environments**: Pre-download `eng.traineddata`, `mya.traineddata`, and `tha.traineddata` to a local folder and pass `langPath` / `cachePath` to `new TesseractJsEngine({ langPath, cachePath })` (or plug in a native `OcrEngine`).

## Local Benchmarking (Private Samples)

To evaluate accuracy and latency on your own real payment slips without ever committing private screenshots or personal data, place them in `local-samples/` (ignored by `.gitignore` along with `*.local.json`) with optional `<basename>.json` ground-truth files:

```text
local-samples/
├── kbz-01.png
├── kbz-01.json
├── promptpay-01.jpg
├── promptpay-01.json
└── wave-01.png        # ground-truth JSON is optional (still measures latency & warnings)
```

Example synthetic ground-truth file (`local-samples/kbz-01.json`):

```json
{
  "provider": "kbzpay",
  "transactionId": "01003568123456789012",
  "amount": 50000,
  "currency": "MMK",
  "timestamp": "2026-12-14T10:35:22+06:30",
  "qrPayload": null
}
```

Run the benchmark via the CLI or npm script:

```bash
npm run build
npm run benchmark -- ./local-samples --langs eng+mya+tha
# or directly via the CLI binary (add --json for machine-readable output):
npx sea-slip-parser benchmark ./local-samples --langs eng+mya+tha --json
```

The report prints per-field accuracy (`provider`, `transactionId`, `amount`, `currency`, `timestamp`, `qrPayload`), average & p95 latency (`ms`), average confidence, mismatches, and per-file warnings.

## Output Schema

```json
{
  "provider": "kbzpay",
  "documentType": "payment_slip",
  "transactionId": "01003568123456789012",
  "amount": 50000,
  "currency": "MMK",
  "senderName": "Demo Sender",
  "receiverName": "Demo Receiver",
  "timestamp": "2026-12-14T10:35:22+06:30",
  "qrPayload": null,
  "confidence": 0.9808,
  "warnings": []
}
```

## Security & Privacy Notice

- **Not Fraud Verification**: Local OCR and EMVCo/QR parsing (including CRC16 checksum validation) extract and structure visible slip fields, but **do not cryptographically verify** that a payment actually settled. Edited or forged screenshots can pass OCR and CRC checks. Always verify transactions against official bank/wallet APIs, webhooks, or settlement statements before releasing goods or funds.
- **Protect Personal Data**: Never commit real payment slip screenshots, account numbers, phone numbers, or personal ground-truth files to Git. Keep private test fixtures inside `local-samples/` (gitignored) and redact any `--debug` output before sharing issue reports.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

[MIT](./LICENSE)
