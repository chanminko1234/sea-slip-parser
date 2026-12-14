import type { ParsedSlipDraft, ParserContext, ProviderParser } from "../types.js";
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

const MYANMAR_OFFSET = "+06:30";

export const wavepayParser: ProviderParser = {
  name: "wavepay",
  priority: 100,

  detect(ctx: ParserContext): number {
    const text = ctx.normalizedText;
    const qr = ctx.qr?.rawPayload ?? "";
    let score = 0;

    if (/\bWave\s*(?:Pay|Money)\b/i.test(text) || /Wave(?:Pay|Money)/i.test(qr)) {
      score += 0.75;
    }
    if (/\bWave\s*Account\b/i.test(text)) {
      score += 0.35;
    }
    if (/\bSend\s*Money\b/i.test(text) && /\b(?:Transaction\s*ID|Txn\s*ID)\b/i.test(text)) {
      score += 0.25;
    }
    if (/\b(?:MMK|Ks\.?)\b|ကျပ်/i.test(text)) {
      score += 0.1;
    }

    return Math.min(1, Number(score.toFixed(4)));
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

    // 1. Transaction ID
    const rawTxnId = extractLabeledValue(
      lines,
      /^(?:Transaction\s*ID|Txn\s*ID|Trans\.?\s*ID|Transaction\s*No\.?|Reference(?:\s*No\.?)?|Ref\.?\s*No\.?)\s*[:\-]?\s*(.*)$/i,
    );
    const transactionId = normalizeTransactionId(rawTxnId);
    if (!transactionId) {
      warnings.push("[MISSING_TRANSACTION_ID] Missing or unrecognized WavePay transactionId");
    }

    // 2. Amount (skip Fee / Commission lines)
    let amount: number | null = null;
    const labeledAmount = extractLabeledValue(
      lines,
      /^(?:Amount|Transfer\s*Amount|Send\s*Amount|Total\s*Amount|Total)\s*[:\-]?\s*(.*)$/i,
      { validateCandidate: (c) => parseAmount(c) !== null },
    );
    if (labeledAmount) {
      amount = parseAmount(labeledAmount);
    }

    if (amount === null) {
      for (const line of lines) {
        if (/\b(?:fee|charge|commission|balance)\b/i.test(line)) continue;
        const normalizedLine = normalizeScriptDigits(line);
        const m = normalizedLine.match(
          /([+-]?\s*[\dOoIlSs,]+(?:\.[\dOoIlSs]{1,2})?\s*(?:Ks\.?|MMK|Kyat|ကျပ်))/i,
        );
        if (m?.[1]) {
          amount = parseAmount(m[1]);
          if (amount !== null) break;
        }
      }
    }

    if (amount === null) {
      warnings.push("[MISSING_AMOUNT] Missing or unparseable WavePay amount");
    }

    // 3. Currency
    const detectedCurrency = detectCurrency(ctx.normalizedText);
    const currency = detectedCurrency ?? "MMK";
    if (!detectedCurrency) {
      warnings.push(
        "[CURRENCY_INFERRED] Currency not explicitly found in OCR text; defaulted to MMK for WavePay",
      );
    }

    // 4. Sender & Receiver
    const senderName = cleanPartyName(
      extractLabeledValue(lines, /^(?:From|Sender|From\s*Account|Payer)\s*[:\-]?\s*(.*)$/i),
    );
    const receiverName = cleanPartyName(
      extractLabeledValue(
        lines,
        /^(?:To|Receiver|Recipient|Send\s*To|To\s*Account|Merchant)\s*[:\-]?\s*(.*)$/i,
      ),
    );

    if (!receiverName) {
      warnings.push("[MISSING_RECEIVER] Missing WavePay receiverName");
    }

    // 5. Timestamp
    const rawTime =
      extractLabeledValue(
        lines,
        /^(?:Date\s*(?:&|and|\/)?\s*Time|Transaction\s*Date|Transaction\s*Time|Date|Time)\s*[:\-]?\s*(.*)$/i,
        { validateCandidate: (c) => parseTimestampToIso(c, MYANMAR_OFFSET) !== null },
      ) ??
      digitNormalizedText.match(
        /(\d{1,2}[\s/-](?:[A-Za-z]{3,9}|\d{1,2})[\s/-]\d{2,4}[\s,-]+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?)/i,
      )?.[1] ??
      null;

    const timestamp = parseTimestampToIso(rawTime, MYANMAR_OFFSET);
    if (!timestamp) {
      warnings.push("[MISSING_TIMESTAMP] Missing or unparseable WavePay timestamp");
    }

    const confidence = computeConfidence({
      ocrConfidence: ctx.ocr.confidence,
      hasTransactionId: transactionId !== null,
      hasAmount: amount !== null,
      hasCurrency: detectedCurrency !== null,
      hasTimestamp: timestamp !== null,
      hasParty: senderName !== null || receiverName !== null,
      hasVerifiedQr: Boolean(emvco?.crcValid),
      hasFailedQrCrc,
    });

    return {
      provider: "wavepay",
      documentType: "payment_slip",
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
