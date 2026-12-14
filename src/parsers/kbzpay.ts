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

export const kbzpayParser: ProviderParser = {
  name: "kbzpay",
  priority: 100,

  detect(ctx: ParserContext): number {
    const text = ctx.normalizedText;
    const qr = ctx.qr?.rawPayload ?? "";
    let score = 0;

    if (/\bKBZ\s*Pay\b/i.test(text) || /KBZPay/i.test(qr)) {
      score += 0.75;
    }
    if (/\bKBZ\s*Bank\b/i.test(text)) {
      score += 0.35;
    }
    if (/\bTransaction\s*(?:No|Number)\.?\b/i.test(text) && /\bTransfer\s*To\b/i.test(text)) {
      score += 0.25;
    }
    if (/ငွေလွှဲ|လုပ်ဆောင်မှုအမှတ်|KBZ/i.test(text)) {
      score += 0.15;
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
    const rawTxnId =
      extractLabeledValue(
        lines,
        /^(?:Transaction\s*(?:No|Number|ID)\.?|Trans\.?\s*(?:No|ID)\.?|Txn\s*ID|Reference\s*No\.?|Ref\.?\s*No\.?|လုပ်ဆောင်မှုအမှတ်)\s*[:\-]?\s*(.*)$/i,
      ) ??
      digitNormalizedText.match(/\b(\d{18,22})\b/)?.[1] ??
      null;

    const transactionId = normalizeTransactionId(rawTxnId);
    if (!transactionId) {
      warnings.push("[MISSING_TRANSACTION_ID] Missing or unrecognized KBZPay transactionId");
    }

    // 2. Amount (avoid matching "Fee" lines)
    let amount: number | null = null;
    const labeledAmount = extractLabeledValue(
      lines,
      /^(?:Amount|Transfer\s*Amount|Payment\s*Amount|Total\s*Amount|ငွေပမာဏ)\s*[:\-]?\s*(.*)$/i,
      { validateCandidate: (c) => parseAmount(c) !== null },
    );
    if (labeledAmount) {
      amount = parseAmount(labeledAmount);
    }

    if (amount === null) {
      for (const line of lines) {
        if (/\b(?:fee|charge|balance)\b/i.test(line)) continue;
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
      warnings.push("[MISSING_AMOUNT] Missing or unparseable KBZPay amount");
    }

    // 3. Currency
    const detectedCurrency = detectCurrency(ctx.normalizedText);
    const currency = detectedCurrency ?? "MMK";
    if (!detectedCurrency) {
      warnings.push(
        "[CURRENCY_INFERRED] Currency not explicitly found in OCR text; defaulted to MMK for KBZPay",
      );
    }

    // 4. Sender & Receiver (raw lines preserved so names are never digit-corrupted)
    const senderName = cleanPartyName(
      extractLabeledValue(lines, /^(?:Transfer\s*From|From|Sender|Payer|ပေးပို့သူ)\s*[:\-]?\s*(.*)$/i),
    );
    const receiverName = cleanPartyName(
      extractLabeledValue(
        lines,
        /^(?:Transfer\s*To|To|Receiver|Recipient|Merchant|Pay\s*To|လက်ခံသူ)\s*[:\-]?\s*(.*)$/i,
      ),
    );

    if (!receiverName) {
      warnings.push("[MISSING_RECEIVER] Missing KBZPay receiverName");
    }

    // 5. Timestamp
    const rawTime =
      extractLabeledValue(
        lines,
        /^(?:Transaction\s*Time|Date\s*(?:&|and|\/)?\s*Time|Time|Date|အချိန်)\s*[:\-]?\s*(.*)$/i,
        { validateCandidate: (c) => parseTimestampToIso(c, MYANMAR_OFFSET) !== null },
      ) ??
      digitNormalizedText.match(
        /(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?)/i,
      )?.[1] ??
      null;

    const timestamp = parseTimestampToIso(rawTime, MYANMAR_OFFSET);
    if (!timestamp) {
      warnings.push("[MISSING_TIMESTAMP] Missing or unparseable KBZPay timestamp");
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
      provider: "kbzpay",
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
