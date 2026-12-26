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

const THAILAND_OFFSET = "+07:00";

export const scbeasyParser: ProviderParser = {
  name: "scbeasy",
  priority: 105,

  detect(ctx: ParserContext): number {
    const text = ctx.normalizedText;
    const emvco = ctx.qr?.emvco;
    let score = 0;

    if (/\bSCB\s*EASY\b|\bSiam\s*Commercial\s*Bank\b|ธนาคารไทยพาณิชย์|ไทยพาณิชย์/i.test(text)) {
      score += 0.8;
    } else if (/\bSCB\b/.test(text)) {
      score += 0.55;
    }
    if (emvco?.isThaiSlipVerify && emvco.bankCode === "014") {
      score += 0.35;
    }
    if (/โอนเงินสำเร็จ|รหัสอ้างอิง|เลขที่รายการ|จำนวนเงิน|ค่าธรรมเนียม/i.test(text)) {
      score += 0.15;
    }
    if (/\b(?:THB|Baht)\b|บาท|฿/i.test(text)) {
      score += 0.1;
    }

    score = Math.min(1, score);

    // Preserve promptpay detection when the slip explicitly identifies itself as PromptPay
    if (/\bPrompt\s*Pay\b|พร้อมเพย์/i.test(text)) {
      score = Math.min(score, 0.65);
    }

    return Math.max(0, Math.min(1, Number(score.toFixed(4))));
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

    // 1. Transaction ID (prefer verified Thai mini-QR ref verbatim when available)
    const ocrTxnId = extractLabeledValue(
      lines,
      /^(?:Transaction\s*(?:ID|No\.?)|Trans\.?\s*(?:ID|No\.?)|Reference(?:\s*(?:ID|No\.?))?|Ref\.?(?:\s*ID|\s*No\.?)?|รหัสอ้างอิง|เลขที่รายการ)\s*[:\-]?\s*(.*)$/i,
    );
    const qrTxnId = emvco?.transactionRef?.trim() || null;
    const transactionId = qrTxnId ?? normalizeTransactionId(ocrTxnId);

    if (!transactionId) {
      warnings.push("[MISSING_TRANSACTION_ID] Missing or unrecognized SCB EASY transactionId");
    }

    // 2. Amount
    let amount: number | null = null;
    const labeledAmount = extractLabeledValue(
      lines,
      /^(?:Amount|Total\s*Amount|Transfer\s*Amount|จำนวนเงิน|ยอดโอน)\s*[:\-]?\s*(.*)$/i,
      { validateCandidate: (c) => parseAmount(c) !== null },
    );
    if (labeledAmount) {
      amount = parseAmount(labeledAmount);
    }

    if (amount === null) {
      for (const line of lines) {
        if (/\b(?:fee|balance)\b|ค่าธรรมเนียม/i.test(line)) continue;
        const normalizedLine = normalizeScriptDigits(line);
        const m = normalizedLine.match(
          /([+-]?\s*[\dOoIlSs,]+(?:\.[\dOoIlSs]{1,2})?\s*(?:THB|Baht|บาท|฿)|(?:฿|THB)\s*[\dOoIlSs,]+(?:\.[\dOoIlSs]{1,2})?)/i,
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
      warnings.push("[MISSING_AMOUNT] Missing or unparseable SCB EASY amount");
    }

    // 3. Currency
    const detectedCurrency = emvco?.currency ?? detectCurrency(ctx.normalizedText);
    const currency = detectedCurrency ?? "THB";
    if (!detectedCurrency) {
      warnings.push(
        "[CURRENCY_INFERRED] Currency not explicitly found; defaulted to THB for SCB EASY",
      );
    }

    // 4. Sender & Receiver
    const senderName = cleanPartyName(
      extractLabeledValue(lines, /^(?:From|Sender|จาก|ผู้โอน)\s*[:\-]?\s*(.*)$/i),
    );
    const receiverName = cleanPartyName(
      extractLabeledValue(lines, /^(?:To|Receiver|Recipient|ไปยัง|ถึง|ผู้รับเงิน)\s*[:\-]?\s*(.*)$/i) ??
        emvco?.merchantName ??
        null,
    );

    if (!receiverName) {
      warnings.push("[MISSING_RECEIVER] Missing SCB EASY receiverName");
    }

    // 5. Timestamp (Thai BE dates, Thai digits, multiline Date/Time)
    const rawTime =
      extractLabeledValue(
        lines,
        /^(?:Date\s*(?:&|and|\/)?\s*Time|Transaction\s*Date|Date|Time|วันที่|วันเวลา)\s*[:\-]?\s*(.*)$/i,
        { validateCandidate: (c) => parseTimestampToIso(c, THAILAND_OFFSET) !== null },
      ) ??
      digitNormalizedText.match(
        /(\d{1,2}\s+(?:[A-Za-z]{3,9}|[ก-๙.]+)\s+\d{2,4}[\s,-]+\d{1,2}:\d{2}(?::\d{2})?)/i,
      )?.[1] ??
      digitNormalizedText.match(
        /(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}[\s,-]+\d{1,2}:\d{2}(?::\d{2})?)/i,
      )?.[1] ??
      null;

    const timestamp = parseTimestampToIso(rawTime, THAILAND_OFFSET);
    if (!timestamp) {
      warnings.push("[MISSING_TIMESTAMP] Missing or unparseable SCB EASY timestamp");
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
      provider: "scbeasy",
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
