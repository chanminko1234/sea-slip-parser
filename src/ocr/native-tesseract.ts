import { spawn } from "node:child_process";
import type { BoundingBox, OcrEngine, OcrLine, OcrResult, OcrWord } from "../types.js";

export interface NativeTesseractRunInput {
  binaryPath: string;
  args: string[];
  stdin: Buffer;
  timeoutMs: number;
}

export interface NativeTesseractRunOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export type NativeTesseractRunner = (
  input: NativeTesseractRunInput,
) => Promise<NativeTesseractRunOutput>;

export interface NativeTesseractEngineOptions {
  /** Path to the system `tesseract` binary (default: `"tesseract"`) */
  binaryPath?: string;
  /** Tesseract Page Segmentation Mode (`--psm <0..13>`) */
  psm?: number;
  /** Tesseract OCR Engine Mode (`--oem <0..3>`) */
  oem?: number;
  /** Optional `--tessdata-dir` path for custom/air-gapped traineddata directory */
  tessdataDir?: string;
  /** Per-image timeout in milliseconds (default: 30000) */
  timeoutMs?: number;
  /** Optional extra CLI flags passed to `tesseract` before output format */
  extraArgs?: string[];
  /** Optional custom process runner (primarily for testing/mocking) */
  runner?: NativeTesseractRunner;
}

function defaultRunner(input: NativeTesseractRunInput): Promise<NativeTesseractRunOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(input.binaryPath, input.args, {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer =
      input.timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill("SIGKILL");
            reject(
              new Error(
                `Native Tesseract binary "${input.binaryPath}" timed out after ${input.timeoutMs}ms.`,
              ),
            );
          }, input.timeoutMs)
        : null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
    };

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err.code === "ENOENT") {
        reject(
          new Error(
            `Native Tesseract binary "${input.binaryPath}" was not found on PATH. Install tesseract-ocr (e.g., "brew install tesseract tesseract-lang" or "apt-get install tesseract-ocr") or provide a valid binaryPath.`,
          ),
        );
        return;
      }
      reject(
        new Error(`Failed to spawn Native Tesseract binary "${input.binaryPath}": ${err.message}`),
      );
    });

    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        exitCode,
      });
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE if process exits early before consuming all stdin
    });
    child.stdin.end(input.stdin);
  });
}

function clampConfidence(raw: number): number {
  if (!Number.isFinite(raw) || raw < 0) return 0;
  const normalized = raw > 1 ? raw / 100 : raw;
  return Math.max(0, Math.min(1, Number(normalized.toFixed(4))));
}

/**
 * Parses Tesseract TSV output (`tesseract stdin stdout ... tsv`) into structured
 * lines, words, bounding boxes, and normalized 0..1 confidence.
 */
export function parseTesseractTsv(tsv: string): {
  text: string;
  lines: OcrLine[];
  words: OcrWord[];
  confidence: number;
} {
  const rows = tsv.split(/\r?\n/);
  if (rows.length <= 1) {
    return { text: "", lines: [], words: [], confidence: 0 };
  }

  const words: OcrWord[] = [];
  const lineGroups = new Map<string, OcrWord[]>();
  const lineOrder: string[] = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const cols = row.split("\t");
    if (cols.length < 12) continue;

    const level = cols[0];
    if (level !== "5") continue;

    const wordText = cols.slice(11).join("\t").trim();
    if (!wordText) continue;

    const pageNum = cols[1] ?? "0";
    const blockNum = cols[2] ?? "0";
    const parNum = cols[3] ?? "0";
    const lineNum = cols[4] ?? "0";
    const left = Number.parseInt(cols[6] ?? "0", 10);
    const top = Number.parseInt(cols[7] ?? "0", 10);
    const width = Number.parseInt(cols[8] ?? "0", 10);
    const height = Number.parseInt(cols[9] ?? "0", 10);
    const rawConf = Number.parseFloat(cols[10] ?? "-1");

    const bbox: BoundingBox | undefined =
      Number.isFinite(left) &&
      Number.isFinite(top) &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0
        ? { x0: left, y0: top, x1: left + width, y1: top + height }
        : undefined;

    const word: OcrWord = {
      text: wordText,
      confidence: clampConfidence(rawConf),
      ...(bbox ? { bbox } : {}),
    };

    words.push(word);

    const lineKey = `${pageNum}:${blockNum}:${parNum}:${lineNum}`;
    let group = lineGroups.get(lineKey);
    if (!group) {
      group = [];
      lineGroups.set(lineKey, group);
      lineOrder.push(lineKey);
    }
    group.push(word);
  }

  const lines: OcrLine[] = [];
  for (const key of lineOrder) {
    const group = lineGroups.get(key);
    if (!group || group.length === 0) continue;

    const lineText = group.map((w) => w.text).join(" ").trim();
    if (!lineText) continue;

    const lineConf =
      group.reduce((sum, w) => sum + w.confidence, 0) / group.length;

    const boxes = group.map((w) => w.bbox).filter((b): b is BoundingBox => Boolean(b));
    const lineBbox: BoundingBox | undefined =
      boxes.length > 0
        ? {
            x0: Math.min(...boxes.map((b) => b.x0)),
            y0: Math.min(...boxes.map((b) => b.y0)),
            x1: Math.max(...boxes.map((b) => b.x1)),
            y1: Math.max(...boxes.map((b) => b.y1)),
          }
        : undefined;

    lines.push({
      text: lineText,
      confidence: Number(lineConf.toFixed(4)),
      ...(lineBbox ? { bbox: lineBbox } : {}),
      words: group,
    });
  }

  const overallConfidence =
    words.length > 0
      ? Number((words.reduce((sum, w) => sum + w.confidence, 0) / words.length).toFixed(4))
      : 0;

  return {
    text: lines.map((l) => l.text).join("\n"),
    lines,
    words,
    confidence: overallConfidence,
  };
}

/**
 * High-throughput local OCR engine backed by the native system `tesseract` CLI.
 * Pipes image buffers directly over stdin/stdout in TSV mode without temp files.
 */
export class NativeTesseractEngine implements OcrEngine {
  public readonly name = "native-tesseract";
  private readonly binaryPath: string;
  private readonly psm?: number;
  private readonly oem?: number;
  private readonly tessdataDir?: string;
  private readonly timeoutMs: number;
  private readonly extraArgs: string[];
  private readonly runner: NativeTesseractRunner;

  constructor(options: NativeTesseractEngineOptions = {}) {
    this.binaryPath = options.binaryPath ?? "tesseract";
    this.psm = options.psm;
    this.oem = options.oem;
    this.tessdataDir = options.tessdataDir;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.extraArgs = options.extraArgs ?? [];
    this.runner = options.runner ?? defaultRunner;
  }

  public buildArgs(langs: string[]): string[] {
    const normalizedLangs =
      langs.length > 0 ? langs.map((l) => l.trim()).filter(Boolean) : ["eng"];

    const args: string[] = ["stdin", "stdout", "-l", normalizedLangs.join("+")];

    if (this.psm !== undefined) {
      args.push("--psm", String(this.psm));
    }
    if (this.oem !== undefined) {
      args.push("--oem", String(this.oem));
    }
    if (this.tessdataDir) {
      args.push("--tessdata-dir", this.tessdataDir);
    }
    if (this.extraArgs.length > 0) {
      args.push(...this.extraArgs);
    }

    args.push("tsv");
    return args;
  }

  public async recognize(image: Buffer, langs: string[] = ["eng"]): Promise<OcrResult> {
    const normalizedLangs =
      langs.length > 0 ? langs.map((l) => l.trim()).filter(Boolean) : ["eng"];
    const args = this.buildArgs(normalizedLangs);

    const output = await this.runner({
      binaryPath: this.binaryPath,
      args,
      stdin: image,
      timeoutMs: this.timeoutMs,
    });

    if (output.exitCode !== 0) {
      const detail = output.stderr.trim() || `exit code ${String(output.exitCode)}`;
      throw new Error(
        `Native Tesseract failed (${detail}). Ensure language data for "${normalizedLangs.join("+")}" is installed.`,
      );
    }

    const parsed = parseTesseractTsv(output.stdout);

    return {
      text: parsed.text,
      lines: parsed.lines,
      words: parsed.words,
      confidence: parsed.confidence,
      engine: this.name,
      languages: normalizedLangs,
    };
  }
}
