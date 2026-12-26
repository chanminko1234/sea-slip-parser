import type { ParserContext, ProviderParser } from "../types.js";
import { ayapayParser } from "./ayapay.js";
import { cbpayParser } from "./cbpay.js";
import { genericParser } from "./generic.js";
import { kbzpayParser } from "./kbzpay.js";
import { kplusParser } from "./kplus.js";
import { promptpayParser } from "./promptpay.js";
import { scbeasyParser } from "./scbeasy.js";
import { wavepayParser } from "./wavepay.js";

export const DETECTION_THRESHOLD = 0.35;

export interface DetectionMatch {
  parser: ProviderParser;
  score: number;
}

/**
 * Registry managing built-in and user-registered provider parsers.
 */
export class ParserRegistry {
  private readonly parsers = new Map<string, ProviderParser>();
  private readonly fallback: ProviderParser;

  constructor(initialParsers: ProviderParser[] = [], fallback: ProviderParser = genericParser) {
    this.fallback = fallback;
    for (const parser of initialParsers) {
      this.register(parser);
    }
  }

  public register(parser: ProviderParser): void {
    const key = parser.name.trim().toLowerCase();
    if (!key) {
      throw new Error("ProviderParser must have a non-empty name.");
    }
    this.parsers.set(key, parser);
  }

  public unregister(name: string): boolean {
    return this.parsers.delete(name.trim().toLowerCase());
  }

  public get(name: string): ProviderParser | undefined {
    const key = name.trim().toLowerCase();
    if (key === "unknown") {
      return this.fallback;
    }
    return this.parsers.get(key);
  }

  public list(): ProviderParser[] {
    return Array.from(this.parsers.values());
  }

  public clone(extraParsers: ProviderParser[] = []): ParserRegistry {
    const copy = new ParserRegistry(this.list(), this.fallback);
    for (const parser of extraParsers) {
      copy.register(parser);
    }
    return copy;
  }

  public detect(ctx: ParserContext, threshold = DETECTION_THRESHOLD): DetectionMatch {
    let best: DetectionMatch | null = null;

    for (const parser of this.parsers.values()) {
      const score = Math.max(0, Math.min(1, parser.detect(ctx)));
      if (score < threshold) continue;

      if (
        !best ||
        score > best.score ||
        (score === best.score && (parser.priority ?? 0) > (best.parser.priority ?? 0))
      ) {
        best = { parser, score };
      }
    }

    if (best) {
      return best;
    }

    return {
      parser: this.fallback,
      score: Math.max(0, Math.min(1, this.fallback.detect(ctx))),
    };
  }
}

export const defaultRegistry = new ParserRegistry([
  kbzpayParser,
  wavepayParser,
  cbpayParser,
  ayapayParser,
  promptpayParser,
  kplusParser,
  scbeasyParser,
]);

/**
 * Registers a custom provider parser in the global default registry.
 */
export function registerParser(parser: ProviderParser): void {
  defaultRegistry.register(parser);
}

/**
 * Unregisters a provider parser from the global default registry.
 */
export function unregisterParser(name: string): boolean {
  return defaultRegistry.unregister(name);
}

export {
  ayapayParser,
  cbpayParser,
  genericParser,
  kbzpayParser,
  kplusParser,
  promptpayParser,
  scbeasyParser,
  wavepayParser,
};
export * from "./utils.js";
