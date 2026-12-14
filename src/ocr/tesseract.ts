import { createWorker, type Worker } from "tesseract.js";
import type { BoundingBox, OcrEngine, OcrLine, OcrResult, OcrWord } from "../types.js";

export interface TesseractJsEngineOptions {
  /** Optional local directory or URL for `.traineddata` files (for fully air-gapped offline usage) */
  langPath?: string;
  /** Optional cache path for downloaded language data */
  cachePath?: string;
  /** Reuse Tesseract workers across calls for the same language set (default: true) */
  reuseWorkers?: boolean;
}

interface TesseractWordLike {
  text?: string;
  confidence?: number;
  bbox?: BoundingBox;
}

interface TesseractLineLike {
  text?: string;
  confidence?: number;
  bbox?: BoundingBox;
  words?: TesseractWordLike[];
}

interface TesseractBlockLike {
  paragraphs?: Array<{
    lines?: TesseractLineLike[];
  }>;
}

function normalizeConfidence(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return 0;
  }
  const normalized = raw > 1 ? raw / 100 : raw;
  return Math.max(0, Math.min(1, Number(normalized.toFixed(4))));
}

function extractLinesAndWords(data: {
  text?: string;
  confidence?: number;
  blocks?: TesseractBlockLike[] | null;
  lines?: TesseractLineLike[] | null;
  words?: TesseractWordLike[] | null;
}): { lines: OcrLine[]; words: OcrWord[] } {
  const lines: OcrLine[] = [];
  const words: OcrWord[] = [];

  const rawLines: TesseractLineLike[] = [];
  if (Array.isArray(data.blocks)) {
    for (const block of data.blocks) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) {
          rawLines.push(line);
        }
      }
    }
  } else if (Array.isArray(data.lines)) {
    rawLines.push(...data.lines);
  }

  for (const rawLine of rawLines) {
    const lineText = (rawLine.text ?? "").trim();
    if (!lineText) continue;

    const lineWords: OcrWord[] = [];
    for (const rawWord of rawLine.words ?? []) {
      const wordText = (rawWord.text ?? "").trim();
      if (!wordText) continue;
      const mappedWord: OcrWord = {
        text: wordText,
        confidence: normalizeConfidence(rawWord.confidence),
        ...(rawWord.bbox ? { bbox: rawWord.bbox } : {}),
      };
      lineWords.push(mappedWord);
      words.push(mappedWord);
    }

    lines.push({
      text: lineText,
      confidence: normalizeConfidence(rawLine.confidence),
      ...(rawLine.bbox ? { bbox: rawLine.bbox } : {}),
      ...(lineWords.length > 0 ? { words: lineWords } : {}),
    });
  }

  // Fallback if blocks/lines were unavailable: split raw text into lines
  if (lines.length === 0 && typeof data.text === "string" && data.text.trim().length > 0) {
    const fallbackConfidence = normalizeConfidence(data.confidence);
    for (const lineText of data.text.split(/\r?\n/)) {
      const trimmed = lineText.trim();
      if (trimmed) {
        lines.push({ text: trimmed, confidence: fallbackConfidence });
      }
    }
  }

  if (words.length === 0 && Array.isArray(data.words)) {
    for (const rawWord of data.words) {
      const wordText = (rawWord.text ?? "").trim();
      if (!wordText) continue;
      words.push({
        text: wordText,
        confidence: normalizeConfidence(rawWord.confidence),
        ...(rawWord.bbox ? { bbox: rawWord.bbox } : {}),
      });
    }
  }

  return { lines, words };
}

/**
 * Local OCR engine backed by `tesseract.js`, supporting `eng`, `mya`, and `tha`
 * (or any Tesseract-supported language codes).
 */
export class TesseractJsEngine implements OcrEngine {
  public readonly name = "tesseract.js";
  private readonly options: TesseractJsEngineOptions;
  private readonly workers = new Map<string, Promise<Worker>>();

  constructor(options: TesseractJsEngineOptions = {}) {
    this.options = {
      reuseWorkers: true,
      ...options,
    };
  }

  private async getWorker(langKey: string): Promise<Worker> {
    const create = async (): Promise<Worker> => {
      const workerOptions: Record<string, unknown> = {};
      if (this.options.langPath) {
        workerOptions["langPath"] = this.options.langPath;
      }
      if (this.options.cachePath) {
        workerOptions["cachePath"] = this.options.cachePath;
      }
      return createWorker(langKey, undefined, workerOptions);
    };

    if (!this.options.reuseWorkers) {
      return create();
    }

    let workerPromise = this.workers.get(langKey);
    if (!workerPromise) {
      workerPromise = create();
      this.workers.set(langKey, workerPromise);
    }
    return workerPromise;
  }

  public async recognize(image: Buffer, langs: string[] = ["eng"]): Promise<OcrResult> {
    const normalizedLangs = langs.length > 0 ? langs.map((l) => l.trim()).filter(Boolean) : ["eng"];
    const langKey = normalizedLangs.join("+");
    const worker = await this.getWorker(langKey);

    try {
      const response = await worker.recognize(image, {}, { text: true, blocks: true });
      const data = response.data as unknown as {
        text?: string;
        confidence?: number;
        blocks?: TesseractBlockLike[] | null;
        lines?: TesseractLineLike[] | null;
        words?: TesseractWordLike[] | null;
      };

      const { lines, words } = extractLinesAndWords(data);
      const confidence = normalizeConfidence(data.confidence);

      return {
        text: (data.text ?? "").trim(),
        lines,
        words,
        confidence,
        engine: this.name,
        languages: normalizedLangs,
      };
    } finally {
      if (!this.options.reuseWorkers) {
        await worker.terminate();
      }
    }
  }

  public async terminate(): Promise<void> {
    const pending = Array.from(this.workers.values());
    this.workers.clear();
    await Promise.all(
      pending.map(async (workerPromise) => {
        try {
          const worker = await workerPromise;
          await worker.terminate();
        } catch {
          // Ignore termination errors for workers that failed to initialize
        }
      }),
    );
  }
}
