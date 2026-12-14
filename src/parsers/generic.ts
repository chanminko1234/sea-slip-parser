import type { DocumentType, ParsedSlipDraft, ParserContext, ProviderParser } from "../types.js";
import {
  cleanPartyName,
  computeConfidence,
  detectCurrency,
  extractLabeledValue,
  LOW_OCR_CONFIDENCE_THRESHOLD,
  normalizeScriptDigits,
  normalizeTransactionId,
  parseAmount,
  parseTimestampToIso,
} from "./utils.js";

const RECEIPT_KEYWORDS =
  /\b(?:RECEIPT|TAX\s*INVOICE|INVOICE|SUBTOTAL|GRAND\s*TOTAL|NET\s*TOTAL|CASH|CHANGE|VAT|QTY|THANK\s*YOU)\b/i;
const SLIP_KEYWORDS = /\b(?:TRANSFER\s*SUCCESSFUL|PAYMENT\s*SUCCESSFUL|TRANSACTION\s*(?:ID|NO))\b/i;

/**
 * Fallback parser for unknown payment providers and basic retail receipts.
 */
export const genericParser: ProviderParser = {
  name: "unknown",
  priority: 0,

  detect(): number {
    return 0.1;
  },

  parse(ctx: ParserContext): ParsedSlipDraft {
    const lines = ctx.normalizedText.split("\n");
    const digitNormalizedText = normalizeScriptDigits(ctx.normalizedText);
    const warnings: string[] = [];
    const emvco = ctx.qr?.emvco ?? null;

    if (ctx.ocr.confidence < LOW_OCR_CONFIDENCE_THRESHOLD) {
      warnings.push(
        `[LOW_OCR_CONFIDENCE] OCR confidence (${ctx.ocr.confidence.toFixed(2)}) is below threshold (${LOW_OCR_CONFIDENCE_THRESHOLD})`,
      );
    }

    const hasFailedQrCrc = Boolean(emvco && !emvco.crcValid);
    if (hasFailedQrCrc) {
      warnings.push("[QR_CRC_INVALID] EMVCo QR payload failed CRC16 checksum verification");
    }

    let documentType: DocumentType = "unknown";
    if (RECEIPT_KEYWORDS.test(ctx.normalizedText)) {
      documentType = "receipt";
    } else if (SLIP_KEYWORDS.test(ctx.normalizedText)) {
      documentType = "payment_slip";
    } else {
      warnings.push(
        "[UNKNOWN_PROVIDER] Could not identify a known payment provider or receipt layout",
      );
    }

    // Transaction / Receipt ID
    const rawId = extractLabeledValue(
      lines,
      /^(?:Receipt\s*(?:No|Number|#)\.?|Invoice\s*(?:No|Number|#)\.?|Order\s*(?:No|ID|#)\.?|Transaction\s*(?:ID|No)\.?|Ref\.?(?:\s*No\.?)?)\s*[:\-]?\s*(.*)$/i,
    );
    const qrTxnId = emvco?.transactionRef?.trim() || null;
    const transactionId = qrTxnId ?? normalizeTransactionId(rawId);
    if (!transactionId) {
      warnings.push("[MISSING_TRANSACTION_ID] Missing transactionId / receipt number");
    }

    // Total / Amount
    const rawAmount = extractLabeledValue(
      lines,
      /^(?:Grand\s*Total|Net\s*Total|Total\s*Amount|Total|Amount\s*Due|Amount)\s*[:\-]?\s*(.*)$/i,
      { validateCandidate: (c) => parseAmount(c) !== null },
    );
    const amount = parseAmount(rawAmount) ?? emvco?.amount ?? null;
    if (amount === null) {
      warnings.push("[MISSING_AMOUNT] Missing or unparseable total amount");
    }

    // Currency
    const currency = emvco?.currency ?? detectCurrency(ctx.normalizedText);
    if (!currency) {
      warnings.push("[MISSING_CURRENCY] Unable to determine currency");
    }

    // Sender & Receiver (for retail receipts, top header line is often merchant name)
    const senderName = cleanPartyName(
      extractLabeledValue(lines, /^(?:From|Customer|Payer|Buyer)\s*[:\-]?\s*(.*)$/i),
    );
    let receiverName = cleanPartyName(
      extractLabeledValue(lines, /^(?:To|Merchant|Store|Shop|Payee|Receiver)\s*[:\-]?\s*(.*)$/i) ??
        emvco?.merchantName ??
        null,
    );
    if (!receiverName && documentType === "receipt" && lines[0]) {
      const candidate = cleanPartyName(lines[0]);
      if (candidate && !RECEIPT_KEYWORDS.test(candidate)) {
        receiverName = candidate;
      }
    }

    // Timestamp
    const defaultOffset = currency === "THB" ? "+07:00" : currency === "MMK" ? "+06:30" : "Z";
    const rawTime =
      extractLabeledValue(lines, /^(?:Date\s*(?:&|and|\/)?\s*Time|Date|Time)\s*[:\-]?\s*(.*)$/i, {
        validateCandidate: (c) => parseTimestampToIso(c, defaultOffset) !== null,
      }) ??
      digitNormalizedText.match(
        /(\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?)/,
      )?.[1] ??
      null;
    const timestamp = parseTimestampToIso(rawTime, defaultOffset);
    if (!timestamp) {
      warnings.push("[MISSING_TIMESTAMP] Missing or unparseable timestamp");
    }

    const confidence = computeConfidence({
      ocrConfidence: ctx.ocr.confidence,
      hasTransactionId: transactionId !== null,
      hasAmount: amount !== null,
      hasCurrency: currency !== null,
      hasTimestamp: timestamp !== null,
      hasParty: senderName !== null || receiverName !== null,
      hasVerifiedQr: Boolean(emvco?.crcValid),
      hasFailedQrCrc,
      isUnknownProvider: true,
    });

    return {
      provider: "unknown",
      documentType,
      transactionId,
      amount,
      currency,
      senderName,
      receiverName,
      timestamp,
      qrPayload: ctx.qr?.rawPayload ?? null,
      confidence,
      warnings,
    };
  },
};
