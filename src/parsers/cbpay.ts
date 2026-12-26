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

export const cbpayParser: ProviderParser = {
  name: "cbpay",
  priority: 100,

  detect(ctx: ParserContext): number {
    const text = ctx.normalizedText;
    const qr = ctx.qr?.rawPayload ?? "";
    let score = 0;

    if (/\bCB\s*Pay\b/i.test(text) || /CBPay/i.test(qr)) {
      score += 0.75;
    }
    if (/\b(?:CB\s*Bank|Co-?operative\s*Bank)\b/i.test(text)) {
      score += 0.45;
    }
    if (/\b(?:Transaction\s*Ref|Trans\.?\s*Ref|Reference\s*No\.?)\b/i.test(text) && /\bCB\b/.test(text)) {
      score += 0.2;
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
        /^(?:Transaction\s*(?:ID|No|Number|Ref(?:erence)?)\.?|Trans\.?\s*(?:ID|No|Ref)\.?|Txn\s*(?:ID|Ref)|Reference(?:\s*(?:ID|No\.?))?|Ref\.?\s*No\.?|လုပ်ဆောင်မှုအမှတ်)\s*[:\-]?\s*(.*)$/i,
      ) ??
      digitNormalizedText.match(/\b(CB[A-Z0-9]{8,20})\b/)?.[1] ??
      null;

    const qrTxnId = emvco?.transactionRef?.trim() || null;
    const transactionId = qrTxnId ?? normalizeTransactionId(rawTxnId);
    if (!transactionId) {
      warnings.push("[MISSING_TRANSACTION_ID] Missing or unrecognized CB Pay transactionId");
    }

    // 2. Amount (avoid matching Fee / Balance lines)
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
        if (/\b(?:fee|charge|commission|balance)\b/i.test(line)) continue;
        const normalizedLine = normalizeScriptDigits(line);
        const m = normalizedLine.match(
          /([+-]?\s*[\dOoIlSs,]+(?:\.[\dOoIlSs]{1,2})?\s*(?:Ks\.?|MMK|Kyat|ကျပ်)|(?:MMK|Ks\.?)\s*[\dOoIlSs,]+(?:\.[\dOoIlSs]{1,2})?)/i,
        );
        if (m?.[1]) {
          amount = parseAmount(m[1]);
          if (amount !== null) break;
        }
      }
    }

    if (amount === null && emvco?.amount !== null && emvco?.amount !== undefined) {
      amount = emvco.amount;
    }

    if (amount === null) {
      warnings.push("[MISSING_AMOUNT] Missing or unparseable CB Pay amount");
    }

    // 3. Currency
    const detectedCurrency = emvco?.currency ?? detectCurrency(ctx.normalizedText);
    const currency = detectedCurrency ?? "MMK";
    if (!detectedCurrency) {
      warnings.push(
        "[CURRENCY_INFERRED] Currency not explicitly found in OCR text; defaulted to MMK for CB Pay",
      );
    }

    // 4. Sender & Receiver
    const senderName = cleanPartyName(
      extractLabeledValue(
        lines,
        /^(?:From\s*Account|Transfer\s*From|From|Sender|Payer|ပေးပို့သူ)\s*[:\-]?\s*(.*)$/i,
      ),
    );
    const receiverName = cleanPartyName(
      extractLabeledValue(
        lines,
        /^(?:To\s*Account|Transfer\s*To|To|Receiver|Recipient|Beneficiary|Merchant|Pay\s*To|လက်ခံသူ)\s*[:\-]?\s*(.*)$/i,
      ) ??
        emvco?.merchantName ??
        null,
    );

    if (!receiverName) {
      warnings.push("[MISSING_RECEIVER] Missing CB Pay receiverName");
    }

    // 5. Timestamp
    const rawTime =
      extractLabeledValue(
        lines,
        /^(?:Transaction\s*(?:Date|Time)|Date\s*(?:&|and|\/)?\s*Time|Date|Time|အချိန်)\s*[:\-]?\s*(.*)$/i,
        { validateCandidate: (c) => parseTimestampToIso(c, MYANMAR_OFFSET) !== null },
      ) ??
      digitNormalizedText.match(
        /(\d{1,2}[\s/-](?:[A-Za-z]{3,9}|\d{1,2})[\s/-]\d{2,4}[\s,-]+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?)/i,
      )?.[1] ??
      null;

    const timestamp = parseTimestampToIso(rawTime, MYANMAR_OFFSET);
    if (!timestamp) {
      warnings.push("[MISSING_TIMESTAMP] Missing or unparseable CB Pay timestamp");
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
      provider: "cbpay",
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
