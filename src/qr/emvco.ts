import type { Currency, EmvCoQrData } from "../types.js";

const PROMPTPAY_AIDS = new Set([
  "A000000677010111", // PromptPay Merchant-Presented (Consumer)
  "A000000677010112", // PromptPay Bill Payment
  "A000000677010113", // PromptPay Merchant
]);

const ISO4217_CURRENCY_MAP: Record<string, Currency> = {
  "764": "THB",
  "104": "MMK",
  "840": "USD",
};

/**
 * Computes CRC16-CCITT (polynomial 0x1021, initial value 0xFFFF)
 * as specified in the EMVCo QR Code Specification.
 */
export function computeCrc16Ccitt(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/**
 * Parses EMVCo TLV (Tag-Length-Value) segments from a string.
 * Each tag is 2 digits, length is 2 digits, followed by `length` characters.
 */
export function parseTlv(payload: string): Record<string, string> | null {
  const tags: Record<string, string> = {};
  let index = 0;

  while (index < payload.length) {
    if (index + 4 > payload.length) {
      return null;
    }
    const tag = payload.slice(index, index + 2);
    const lenStr = payload.slice(index + 2, index + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenStr)) {
      return null;
    }
    const len = Number.parseInt(lenStr, 10);
    const valueStart = index + 4;
    const valueEnd = valueStart + len;
    if (valueEnd > payload.length) {
      return null;
    }
    tags[tag] = payload.slice(valueStart, valueEnd);
    index = valueEnd;
  }

  return Object.keys(tags).length > 0 ? tags : null;
}

function verifyEmvCoCrc(payload: string, crcTag: string): boolean {
  const expectedSuffix = `${crcTag}04`;
  const crcTagPos = payload.lastIndexOf(expectedSuffix);
  if (crcTagPos === -1 || crcTagPos + 8 !== payload.length) {
    return false;
  }
  const dataWithoutCrc = payload.slice(0, crcTagPos + 4);
  const declaredCrc = payload.slice(crcTagPos + 4).toUpperCase();
  return computeCrc16Ccitt(dataWithoutCrc) === declaredCrc;
}

/**
 * Parses an EMVCo QR payload (standard Merchant-Presented QR such as Thai PromptPay,
 * or Thai Bank Mini-QR Slip Verification payload).
 * Returns null if the string is not a valid TLV-encoded EMVCo payload.
 */
export function parseEmvCoQr(payload: string): EmvCoQrData | null {
  const trimmed = payload.trim();
  if (trimmed.length < 12) {
    return null;
  }

  const tags = parseTlv(trimmed);
  if (!tags) {
    return null;
  }

  // Case A: Thai Bank Slip Verification Mini-QR (tag 00 contains sub-TLV with 00=000001, 01=bankCode, 02=transRef, tag 91=CRC)
  const tag00 = tags["00"];
  if (tag00 && tag00.length > 2) {
    const sub00 = parseTlv(tag00);
    if (sub00 && sub00["00"] === "000001" && sub00["01"] && sub00["02"]) {
      const crcValid = tags["91"] ? verifyEmvCoCrc(trimmed, "91") : false;
      const countryCode = tags["51"] ?? tags["58"] ?? "TH";
      return {
        formatIndicator: "000001",
        initiationMethod: null,
        isPromptPay: true,
        isThaiSlipVerify: true,
        promptPayId: null,
        bankCode: sub00["01"] ?? null,
        transactionRef: sub00["02"] ?? null,
        merchantName: null,
        merchantCity: null,
        countryCode,
        currencyCode: "764",
        currency: "THB",
        amount: null,
        crcValid,
        rawTags: tags,
      };
    }
  }

  // Case B: Standard EMVCo Merchant-Presented QR (tag 00 == "01")
  if (tag00 !== "01") {
    return null;
  }

  const initiationRaw = tags["01"];
  const initiationMethod =
    initiationRaw === "11" ? "static" : initiationRaw === "12" ? "dynamic" : null;

  let isPromptPay = false;
  let promptPayId: string | null = null;
  let transactionRef: string | null = null;

  // Check Merchant Account Information tags 29 & 30 (Thai PromptPay / Bill Payment)
  for (const maiTag of ["29", "30"]) {
    const maiValue = tags[maiTag];
    if (!maiValue) continue;
    const subTags = parseTlv(maiValue);
    if (!subTags) continue;

    const aid = subTags["00"]?.toUpperCase();
    if (aid && PROMPTPAY_AIDS.has(aid)) {
      isPromptPay = true;
      promptPayId = subTags["01"] ?? subTags["02"] ?? subTags["03"] ?? null;
      if (maiTag === "30" && subTags["02"]) {
        transactionRef = subTags["02"];
      }
    }
  }

  // Additional Data Field Template (tag 62)
  const tag62 = tags["62"];
  if (tag62) {
    const sub62 = parseTlv(tag62);
    if (sub62) {
      transactionRef = transactionRef ?? sub62["05"] ?? sub62["01"] ?? null;
    }
  }

  const currencyCode = tags["53"] ?? null;
  const currency: Currency = currencyCode ? (ISO4217_CURRENCY_MAP[currencyCode] ?? null) : null;

  const rawAmount = tags["54"];
  let amount: number | null = null;
  if (rawAmount !== undefined) {
    const parsedAmount = Number.parseFloat(rawAmount);
    if (Number.isFinite(parsedAmount) && parsedAmount >= 0) {
      amount = parsedAmount;
    }
  }

  const crcValid = tags["63"] ? verifyEmvCoCrc(trimmed, "63") : false;

  return {
    formatIndicator: tag00,
    initiationMethod,
    isPromptPay,
    isThaiSlipVerify: false,
    promptPayId,
    bankCode: null,
    transactionRef,
    merchantName: tags["59"]?.trim() || null,
    merchantCity: tags["60"]?.trim() || null,
    countryCode: tags["58"] ?? null,
    currencyCode,
    currency,
    amount,
    crcValid,
    rawTags: tags,
  };
}
