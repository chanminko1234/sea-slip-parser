import type { Currency } from "../types.js";

const ENGLISH_MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const THAI_MONTHS: Record<string, number> = {
  "ม.ค.": 1,
  "ม.ค": 1,
  มกราคม: 1,
  "ก.พ.": 2,
  "ก.พ": 2,
  กุมภาพันธ์: 2,
  "มี.ค.": 3,
  "มี.ค": 3,
  มีนาคม: 3,
  "เม.ย.": 4,
  "เม.ย": 4,
  เมษายน: 4,
  "พ.ค.": 5,
  "พ.ค": 5,
  พฤษภาคม: 5,
  "มิ.ย.": 6,
  "มิ.ย": 6,
  มิถุนายน: 6,
  "ก.ค.": 7,
  "ก.ค": 7,
  กรกฎาคม: 7,
  "ส.ค.": 8,
  "ส.ค": 8,
  สิงหาคม: 8,
  "ก.ย.": 9,
  "ก.ย": 9,
  กันยายน: 9,
  "ต.ค.": 10,
  "ต.ค": 10,
  ตุลาคม: 10,
  "พ.ย.": 11,
  "พ.ย": 11,
  พฤศจิกายน: 11,
  "ธ.ค.": 12,
  "ธ.ค": 12,
  ธันวาคม: 12,
};

const MYANMAR_ZERO = 0x1040; // ၀
const THAI_ZERO = 0x0e50; // ๐
const FULLWIDTH_ZERO = 0xff10; // ０

/**
 * Known standalone field label patterns used to guard multiline lookahead so
 * an empty field never steals the next field's label as its value.
 */
const STANDALONE_LABEL_GUARD =
  /^(?:Transaction\s*(?:No|Number|ID|Time|Date)\.?|Trans\.?\s*(?:No|ID)\.?|Txn\s*ID|Reference(?:\s*(?:ID|No\.?))?|Ref(?:\s*No\.?)?|Amount|Transfer\s*Amount|Payment\s*Amount|Send\s*Amount|Total(?:\s*Amount)?|Grand\s*Total|Net\s*Total|Fee|Transfer\s*(?:From|To)|From(?:\s*Account)?|To(?:\s*Account)?|Sender|Receiver|Recipient|Payer|Merchant|Date\s*(?:&|and|\/)?\s*Time|Date|Time|Notes?|Remark|Receipt\s*(?:No|Number|#)\.?|Invoice\s*(?:No|Number|#)\.?|Order\s*(?:No|ID|#)\.?|จำนวนเงิน|ยอดโอน|รหัสอ้างอิง|เลขที่รายการ|จาก|ไปยัง|ถึง|วันที่|วันเวลา|ငွေပမာဏ|လုပ်ဆောင်မှုအမှတ်|ပေးပို့သူ|လက်ခံသူ|အချိန်)\s*[:\-]?$/i;

export const LOW_OCR_CONFIDENCE_THRESHOLD = 0.65;

/**
 * Converts Myanmar digits (၀-၉), Thai digits (๐-٩), and full-width digits (０-９)
 * into ASCII Latin digits (0-9). Safe to call on numeric/date/ID fields without
 * affecting Latin, Myanmar, or Thai letters.
 */
export function normalizeScriptDigits(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= MYANMAR_ZERO && code <= MYANMAR_ZERO + 9) {
      out += String(code - MYANMAR_ZERO);
    } else if (code >= THAI_ZERO && code <= THAI_ZERO + 9) {
      out += String(code - THAI_ZERO);
    } else if (code >= FULLWIDTH_ZERO && code <= FULLWIDTH_ZERO + 9) {
      out += String(code - FULLWIDTH_ZERO);
    } else {
      out += raw[i]!;
    }
  }
  return out;
}

/**
 * Normalizes raw OCR text line endings and excessive horizontal whitespace.
 */
export function normalizeOcrText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * Fixes common OCR character confusions inside numeric strings:
 * Myanmar/Thai digits -> 0-9, O/o -> 0, l/I/| -> 1, S/s -> 5, B -> 8.
 * Intended ONLY for numeric contexts (amounts, numeric timestamps), never party names.
 */
export function fixNumericOcrNoise(raw: string): string {
  const withLatinDigits = normalizeScriptDigits(raw);
  return withLatinDigits
    .replace(/[Oo]/g, "0")
    .replace(/[Il|]/g, "1")
    .replace(/(?<=[\d,.-])[Ss](?=[\d,.-])|^[Ss](?=[\d,.-])|(?<=[\d,.-])[Ss]$/g, "5")
    .replace(/(?<=[\d,.-])B(?=[\d,.-])|^B(?=[\d,.-])|(?<=[\d,.-])B$/g, "8")
    .replace(/\s*([.,])\s*/g, "$1");
}

/**
 * Cleans OCR noise in transaction/reference IDs:
 * - Converts Myanmar/Thai digits to ASCII 0-9
 * - Preserves legitimate alphabetic prefixes/segments (e.g. "WP", "PP", "BOR")
 * - Fixes O/o->0, I/l/|->1, S->5 when the ID is predominantly numeric and the
 *   character is not sandwiched between two alphabetic letters.
 */
export function normalizeTransactionId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = normalizeScriptDigits(raw)
    .trim()
    .replace(/^[:#\-\s]+/, "")
    .replace(/\s+/g, "");
  if (cleaned.length < 4) return null;

  const digitCount = (cleaned.match(/\d/g) ?? []).length;
  const noisyDigitCount = (cleaned.match(/[OoIl|S]/g) ?? []).length;
  if (digitCount > 0 && digitCount + noisyDigitCount >= cleaned.length * 0.7) {
    cleaned = cleaned
      .replace(/(?<![A-HJ-NP-Za-hj-np-z])[Oo]|[Oo](?![A-HJ-NP-Za-hj-np-z])/g, "0")
      .replace(/(?<![A-HJ-NP-Za-hj-np-z])[Il|]|[Il|](?![A-HJ-NP-Za-hj-np-z])/g, "1")
      .replace(/(?<=\d)S(?=\d)|(?<=\d)S$/g, "5");
  }

  return cleaned.length >= 4 ? cleaned : null;
}

/**
 * Parses a monetary amount string (handling Myanmar/Thai digits, commas, signs,
 * currency markers, spaced separators, and OCR digit lookalikes).
 */
export function parseAmount(raw: string | null | undefined): number | null {
  if (!raw) return null;

  // Strip known currency markers and signs first
  const stripped = normalizeScriptDigits(raw)
    .replace(/(?:MMK|THB|USD|US\$|Ks\.?|Kyat|Baht|บาท|ကျပ်|฿|\$)/gi, "")
    .replace(/^[+\-\s]+/, "")
    .trim();

  if (!stripped) return null;

  const fixed = fixNumericOcrNoise(stripped);
  // Extract the primary number pattern like 1,234,567.89 or 15000
  const match = fixed.match(/(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/);
  if (!match?.[1]) return null;

  const numericStr = match[1].replace(/,/g, "");
  const value = Number.parseFloat(numericStr);
  if (!Number.isFinite(value) || value < 0) return null;

  return Math.round(value * 100) / 100;
}

/**
 * Detects currency from text cues.
 */
export function detectCurrency(text: string, fallback: Currency = null): Currency {
  const normalizedDigits = normalizeScriptDigits(text);
  if (/\b(?:MMK|Kyat|Ks\.?)\b|ကျပ်/i.test(normalizedDigits) || /\d\s*Ks\b/i.test(normalizedDigits)) {
    return "MMK";
  }
  if (/\b(?:THB|Baht)\b|บาท|฿/i.test(normalizedDigits)) {
    return "THB";
  }
  if (/\bUSD\b|US\$|\$\s*\d/i.test(normalizedDigits)) {
    return "USD";
  }
  return fallback;
}

/**
 * Cleans an extracted sender/receiver name WITHOUT altering letters or lookalikes.
 */
export function cleanPartyName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^[:\-–—•\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2) return null;
  if (/^[\W_]+$/.test(cleaned)) return null;
  return cleaned;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function normalizeYear(rawYear: number): number {
  // Handle 2-digit years (e.g. 69 in Thai BE -> 2569 BE -> 2026 CE; 26 -> 2026 CE)
  if (rawYear < 100) {
    return rawYear >= 50 ? 2500 + rawYear - 543 : 2000 + rawYear;
  }
  // Convert Thai Buddhist Era (BE) year to Gregorian CE year (e.g. 2569 -> 2026)
  if (rawYear >= 2400 && rawYear <= 2700) {
    return rawYear - 543;
  }
  return rawYear;
}

function formatIsoWithOffset(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  offset: string,
): string | null {
  if (
    year < 1970 ||
    year > 2150 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  // Strict calendar check (rejects rolled-over dates like Feb 31)
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const iso = `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}${offset}`;
  if (Number.isNaN(Date.parse(iso))) return null;
  return iso;
}

function applyMeridiem(hour: number, meridiem?: string): number {
  if (!meridiem) return hour;
  const upper = meridiem.toUpperCase();
  if (upper === "PM" && hour < 12) return hour + 12;
  if (upper === "AM" && hour === 12) return 0;
  return hour;
}

/**
 * Fixes OCR lookalikes only inside numeric date/time tokens while preserving
 * alphabetic month names (e.g. "Dec", "Oct", "Sep") and Thai month strings.
 */
function normalizeTimestampNoise(raw: string): string {
  const withDigits = normalizeScriptDigits(raw).trim().replace(/\s+/g, " ");
  return withDigits
    .split(" ")
    .map((token) => {
      // Skip tokens that are purely alphabetic month names or AM/PM or Thai words
      if (/^[A-Za-z.]+$/.test(token) || /[ก-๙]/.test(token)) {
        return token;
      }
      // If token contains digits or date/time punctuation (/, -, :), fix lookalikes
      if (/[\d:/-]/.test(token)) {
        return token
          .replace(/[Oo]/g, "0")
          .replace(/[Il|]/g, "1")
          .replace(/(?<=[\d:/-])[Ss](?=[\d:/-])|^[Ss](?=[\d:/-])|(?<=[\d:/-])[Ss]$/g, "5");
      }
      return token;
    })
    .join(" ");
}

/**
 * Parses common Southeast Asian payment slip and receipt timestamp strings
 * (including Myanmar/Thai numerals, OCR lookalikes, and Thai Buddhist Era years)
 * into strict ISO-8601 format with timezone offset.
 */
export function parseTimestampToIso(
  raw: string | null | undefined,
  defaultOffset = "+06:30",
): string | null {
  if (!raw) return null;

  const cleaned = normalizeTimestampNoise(raw);

  // 1. Already ISO-8601 with offset or Z
  const isoMatch = cleaned.match(
    /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/,
  );
  if (isoMatch?.[1] && !Number.isNaN(Date.parse(isoMatch[1]))) {
    return isoMatch[1];
  }

  // 2. YYYY-MM-DD HH:mm(:ss)? or YYYY/MM/DD HH:mm(:ss)? (supports BE 4-digit year too)
  const ymdMatch = cleaned.match(
    /(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[\s,T-]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i,
  );
  if (ymdMatch) {
    const year = normalizeYear(Number.parseInt(ymdMatch[1]!, 10));
    const month = Number.parseInt(ymdMatch[2]!, 10);
    const day = Number.parseInt(ymdMatch[3]!, 10);
    const hour = applyMeridiem(ymdMatch[4] ? Number.parseInt(ymdMatch[4], 10) : 0, ymdMatch[7]);
    const minute = ymdMatch[5] ? Number.parseInt(ymdMatch[5], 10) : 0;
    const second = ymdMatch[6] ? Number.parseInt(ymdMatch[6], 10) : 0;
    return formatIsoWithOffset(year, month, day, hour, minute, second, defaultOffset);
  }

  // 3. DD/MM/YYYY HH:mm(:ss)? or DD-MM-YYYY HH:mm(:ss)? (KBZPay, WavePay, Thai slips)
  const dmyMatch = cleaned.match(
    /(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:[\s,-]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i,
  );
  if (dmyMatch) {
    const day = Number.parseInt(dmyMatch[1]!, 10);
    const month = Number.parseInt(dmyMatch[2]!, 10);
    const year = normalizeYear(Number.parseInt(dmyMatch[3]!, 10));
    const hour = applyMeridiem(dmyMatch[4] ? Number.parseInt(dmyMatch[4], 10) : 0, dmyMatch[7]);
    const minute = dmyMatch[5] ? Number.parseInt(dmyMatch[5], 10) : 0;
    const second = dmyMatch[6] ? Number.parseInt(dmyMatch[6], 10) : 0;
    return formatIsoWithOffset(year, month, day, hour, minute, second, defaultOffset);
  }

  // 4. DD MMM YYYY HH:mm(:ss)? (English months, supports both CE and BE years)
  const engMonthMatch = cleaned.match(
    /(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{2,4})(?:[\s,-]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i,
  );
  if (engMonthMatch) {
    const monthKey = engMonthMatch[2]!.toLowerCase();
    const month = ENGLISH_MONTHS[monthKey];
    if (month) {
      const day = Number.parseInt(engMonthMatch[1]!, 10);
      const year = normalizeYear(Number.parseInt(engMonthMatch[3]!, 10));
      const hour = applyMeridiem(
        engMonthMatch[4] ? Number.parseInt(engMonthMatch[4], 10) : 0,
        engMonthMatch[7],
      );
      const minute = engMonthMatch[5] ? Number.parseInt(engMonthMatch[5], 10) : 0;
      const second = engMonthMatch[6] ? Number.parseInt(engMonthMatch[6], 10) : 0;
      return formatIsoWithOffset(year, month, day, hour, minute, second, defaultOffset);
    }
  }

  // 5. Thai date format: e.g. "14 ธ.ค. 2569 - 14:30" or "๑๔ ธ.ค. ๒๕๖๙ ๑๔:๓๐ น."
  const thaiMonthMatch = cleaned.match(
    /(\d{1,2})\s+([ก-๙.]+)\s+(\d{2,4})(?:[\s,-]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  );
  if (thaiMonthMatch) {
    const month = THAI_MONTHS[thaiMonthMatch[2]!];
    if (month) {
      const day = Number.parseInt(thaiMonthMatch[1]!, 10);
      const year = normalizeYear(Number.parseInt(thaiMonthMatch[3]!, 10));
      const hour = thaiMonthMatch[4] ? Number.parseInt(thaiMonthMatch[4], 10) : 0;
      const minute = thaiMonthMatch[5] ? Number.parseInt(thaiMonthMatch[5], 10) : 0;
      const second = thaiMonthMatch[6] ? Number.parseInt(thaiMonthMatch[6], 10) : 0;
      return formatIsoWithOffset(year, month, day, hour, minute, second, defaultOffset);
    }
  }

  return null;
}

export interface ExtractLabeledValueOptions {
  /** Maximum lines to look ahead for multiline label->value layouts (default: 2) */
  maxLookahead?: number;
  /** Optional predicate to validate a next-line candidate */
  validateCandidate?: (candidate: string) => boolean;
}

/**
 * Searches lines for a label regex and returns either the inline value after the label
 * or the next valid non-label value line for multiline layouts (skipping separator-only lines).
 */
export function extractLabeledValue(
  lines: string[],
  labelRegex: RegExp,
  options: ExtractLabeledValueOptions = {},
): string | null {
  const maxLookahead = options.maxLookahead ?? 2;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const match = line.match(labelRegex);
    if (!match) continue;

    // 1. Inline capture group
    const captured = match[1]?.replace(/^[:\-\s]+/, "").trim();
    if (captured && captured.length > 0 && !/^[:\-–—•]+$/.test(captured)) {
      if (!options.validateCandidate || options.validateCandidate(captured)) {
        return captured;
      }
    }

    // 2. Remainder of line after regex match
    const afterMatch = line
      .slice((match.index ?? 0) + match[0].length)
      .replace(/^[:\-\s]+/, "")
      .trim();
    if (afterMatch.length > 0 && !/^[:\-–—•]+$/.test(afterMatch)) {
      if (!options.validateCandidate || options.validateCandidate(afterMatch)) {
        return afterMatch;
      }
    }

    // 3. Multiline lookahead (skip pure-punctuation separator lines, guard against stealing next label)
    for (let offset = 1; offset <= maxLookahead; offset++) {
      const nextLine = lines[i + offset]?.trim();
      if (!nextLine) continue;
      if (/^[:\-–—•]+$/.test(nextLine)) continue;
      if (STANDALONE_LABEL_GUARD.test(nextLine)) break;
      if (!options.validateCandidate || options.validateCandidate(nextLine)) {
        return nextLine;
      }
      break;
    }
  }

  return null;
}

export interface ConfidenceInput {
  ocrConfidence: number;
  hasTransactionId: boolean;
  hasAmount: boolean;
  hasCurrency: boolean;
  hasTimestamp: boolean;
  hasParty: boolean;
  hasVerifiedQr?: boolean;
  hasFailedQrCrc?: boolean;
  isUnknownProvider?: boolean;
}

/**
 * Computes a calibrated 0..1 confidence score:
 * - Missing required fields (`amount`, `transactionId`) apply explicit ceilings so
 *   incomplete parses never appear falsely high-confidence.
 * - Low OCR confidence (`< 0.65`) dampens the score (unless mitigated by verified QR).
 * - Failed QR CRC16 checksum applies a penalty and ceiling.
 */
export function computeConfidence(input: ConfidenceInput): number {
  let fieldScore = 0;
  if (input.hasTransactionId) fieldScore += 0.32;
  if (input.hasAmount) fieldScore += 0.33;
  if (input.hasCurrency) fieldScore += 0.1;
  if (input.hasTimestamp) fieldScore += 0.15;
  if (input.hasParty) fieldScore += 0.1;

  const clampedOcr = Math.max(0, Math.min(1, input.ocrConfidence));
  let score = fieldScore * 0.68 + clampedOcr * 0.32;

  // Penalize low OCR confidence proportionally unless backed by a verified QR
  if (clampedOcr < LOW_OCR_CONFIDENCE_THRESHOLD && !input.hasVerifiedQr) {
    const lowOcrFactor = 0.55 + 0.45 * (clampedOcr / LOW_OCR_CONFIDENCE_THRESHOLD);
    score *= lowOcrFactor;
  }

  // Verified QR bonus only when at least one core field is present
  if (input.hasVerifiedQr && (input.hasTransactionId || input.hasAmount)) {
    score = Math.min(1, score + 0.08);
  }

  // Failed QR CRC penalty + ceiling
  if (input.hasFailedQrCrc) {
    score = Math.min(score - 0.18, 0.72);
  }

  // Required-field ceilings to prevent inflated confidence on partial parses
  if (!input.hasAmount && !input.hasTransactionId) {
    score = Math.min(score, 0.32);
  } else if (!input.hasAmount) {
    score = Math.min(score, 0.55);
  } else if (!input.hasTransactionId) {
    score = Math.min(score, 0.65);
  }

  if (input.isUnknownProvider) {
    score = Math.min(score, 0.8);
  }

  return Math.max(0, Math.min(1, Number(score.toFixed(4))));
}
