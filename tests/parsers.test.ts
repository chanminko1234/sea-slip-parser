import { describe, expect, it } from "vitest";
import {
  createParser,
  registerParser,
  unregisterParser,
  type ProviderParser,
} from "../src/index.js";
import {
  normalizeScriptDigits,
  parseAmount,
  parseTimestampToIso,
} from "../src/parsers/utils.js";
import { parseEmvCoQr } from "../src/qr/emvco.js";
import {
  buildSyntheticPromptPayQr,
  buildSyntheticThaiSlipVerifyQr,
  KBZPAY_HAPPY_TEXT,
  KBZPAY_NOISY_TEXT,
  makeOcrResult,
  PROMPTPAY_HAPPY_TEXT,
  PROMPTPAY_NOISY_TEXT,
  RETAIL_RECEIPT_TEXT,
  WAVEPAY_HAPPY_TEXT,
  WAVEPAY_NOISY_TEXT,
} from "./fixtures/ocr-fixtures.js";

describe("Provider parsers", () => {
  const parser = createParser();

  it("parses KBZPay happy path fixture", () => {
    const result = parser.parseFromContext(makeOcrResult(KBZPAY_HAPPY_TEXT, 0.94));

    expect(result.provider).toBe("kbzpay");
    expect(result.documentType).toBe("payment_slip");
    expect(result.transactionId).toBe("01003568123456789012");
    expect(result.amount).toBe(50000);
    expect(result.currency).toBe("MMK");
    expect(result.senderName).toBe("Demo Sender");
    expect(result.receiverName).toBe("Demo Receiver");
    expect(result.timestamp).toBe("2026-12-14T10:35:22+06:30");
    expect(result.confidence).toBeGreaterThan(0.9);
    expect(result.warnings).toEqual([]);
  });

  it("handles noisy KBZPay OCR text (O vs 0, l vs 1, comma separators)", () => {
    const result = parser.parseFromContext(makeOcrResult(KBZPAY_NOISY_TEXT, 0.78));

    expect(result.provider).toBe("kbzpay");
    expect(result.transactionId).toBe("01003568123456789012");
    expect(result.amount).toBe(1250000.5);
    expect(result.currency).toBe("MMK");
    expect(result.senderName).toBe("Mg Demo");
    expect(result.receiverName).toBe("Ma Test");
    expect(result.timestamp).toBe("2026-12-14T09:15:00+06:30");
  });

  it("normalizes Myanmar digits (၀-၉) in amounts/IDs/dates without corrupting merchant or sender names", () => {
    const myanmarDigitsSlip = `
KBZPay
Payment Successful
ငွေပမာဏ
-၅၀,၀၀၀.၀၀ ကျပ်
လုပ်ဆောင်မှုအမှတ်
၀၁၀၀၃၅၆၈၁၂၃၄၅၆၇၈၉၀၁၂
Transfer From
SOE SAN OO
Transfer To
ILSA COFFEE HOUSE
Date/Time
၁၄/၁၂/၂၀၂၆ ၁၀:၃၅:၂၂
`;
    const result = parser.parseFromContext(makeOcrResult(myanmarDigitsSlip, 0.9));

    expect(result.provider).toBe("kbzpay");
    expect(result.amount).toBe(50000);
    expect(result.currency).toBe("MMK");
    expect(result.transactionId).toBe("01003568123456789012");
    // Sender & receiver names with S, O, I, l must NOT be altered to 5, 0, 1
    expect(result.senderName).toBe("SOE SAN OO");
    expect(result.receiverName).toBe("ILSA COFFEE HOUSE");
    expect(result.timestamp).toBe("2026-12-14T10:35:22+06:30");
  });

  it("handles multiline label-to-value layouts and guards empty labels from stealing the next label", () => {
    const multilineWaveSlip = `
WavePay
Send Money Successful
Amount
:
1 , 2S0 , OOO . 5O Ks
Transaction No.
WP9876S432lO
From
To
OLIVER SOLIS STORE
Date/Time
14-Dec-2O26 O2:45 PM
`;
    const result = parser.parseFromContext(makeOcrResult(multilineWaveSlip, 0.88));

    expect(result.provider).toBe("wavepay");
    expect(result.amount).toBe(1250000.5);
    expect(result.transactionId).toBe("WP9876543210");
    // Empty "From" followed by "To" must NOT steal "To" as senderName
    expect(result.senderName).toBeNull();
    expect(result.receiverName).toBe("OLIVER SOLIS STORE");
    expect(result.timestamp).toBe("2026-12-14T14:45:00+06:30");
  });

  it("parses WavePay happy path fixture and ignores Fee line", () => {
    const result = parser.parseFromContext(makeOcrResult(WAVEPAY_HAPPY_TEXT, 0.91));

    expect(result.provider).toBe("wavepay");
    expect(result.documentType).toBe("payment_slip");
    expect(result.transactionId).toBe("WP9876543210");
    expect(result.amount).toBe(25500);
    expect(result.currency).toBe("MMK");
    expect(result.senderName).toBe("Synthetic User A");
    expect(result.receiverName).toBe("Synthetic User B");
    expect(result.timestamp).toBe("2026-12-14T14:45:00+06:30");
    expect(result.warnings).toEqual([]);
  });

  it("handles noisy WavePay OCR text", () => {
    const result = parser.parseFromContext(makeOcrResult(WAVEPAY_NOISY_TEXT, 0.8));

    expect(result.provider).toBe("wavepay");
    expect(result.transactionId).toBe("9876543210");
    expect(result.amount).toBe(75000);
    expect(result.currency).toBe("MMK");
    expect(result.senderName).toBe("User One");
    expect(result.receiverName).toBe("User Two");
    expect(result.timestamp).toBe("2026-12-14T16:20:00+06:30");
  });

  it("parses Thai PromptPay slip with Buddhist Era date and verified QR", () => {
    const qrPayload = buildSyntheticThaiSlipVerifyQr("004", "016348143022BOR00123");
    const emvco = parseEmvCoQr(qrPayload);

    const result = parser.parseFromContext(makeOcrResult(PROMPTPAY_HAPPY_TEXT, 0.9), {
      rawPayload: qrPayload,
      format: "emvco",
      emvco,
    });

    expect(result.provider).toBe("promptpay");
    expect(result.documentType).toBe("payment_slip");
    expect(result.transactionId).toBe("016348143022BOR00123");
    expect(result.amount).toBe(250.5);
    expect(result.currency).toBe("THB");
    expect(result.senderName).toBe("SOMCHAI DEMO");
    expect(result.receiverName).toBe("DEMO COFFEE SHOP");
    // 2569 BE -> 2026 CE
    expect(result.timestamp).toBe("2026-12-14T14:30:00+07:00");
    expect(result.qrPayload).toBe(qrPayload);
    expect(result.confidence).toBeGreaterThan(0.95);
  });

  it("parses Thai digits (๐-٩), multiline Ref/Date/Time, and Thai Buddhist Era date variants", () => {
    const thaiDigitsSlip = `
PromptPay
โอนเงินสำเร็จ
วันเวลา
๑๔ ธ.ค. ๒๕๖๙ - ๑๔:๓๐
จาก
SOMSAK ORION
ไปยัง
SILOM SALON
จำนวนเงิน
๑,๒๕๐.๕๐ บาท
Ref
PP๒๕๖๙๑๒๑๔๐๐๑
`;
    const result = parser.parseFromContext(makeOcrResult(thaiDigitsSlip, 0.91));

    expect(result.provider).toBe("promptpay");
    expect(result.amount).toBe(1250.5);
    expect(result.currency).toBe("THB");
    expect(result.transactionId).toBe("PP25691214001");
    expect(result.senderName).toBe("SOMSAK ORION");
    expect(result.receiverName).toBe("SILOM SALON");
    expect(result.timestamp).toBe("2026-12-14T14:30:00+07:00");

    // Additional BE & calendar edge checks
    expect(parseTimestampToIso("14/12/2569 09:05", "+07:00")).toBe("2026-12-14T09:05:00+07:00");
    expect(parseTimestampToIso("14 ธ.ค. 69 - 18:45", "+07:00")).toBe("2026-12-14T18:45:00+07:00");
    expect(parseTimestampToIso("14 Dec 2569 10:15", "+07:00")).toBe("2026-12-14T10:15:00+07:00");
    // Invalid calendar date (Feb 31) must be rejected instead of rolling over
    expect(parseTimestampToIso("31/02/2026 10:00", "+07:00")).toBeNull();
  });

  it("handles noisy PromptPay OCR text", () => {
    const result = parser.parseFromContext(makeOcrResult(PROMPTPAY_NOISY_TEXT, 0.82));

    expect(result.provider).toBe("promptpay");
    expect(result.transactionId).toBe("PP20261214999");
    expect(result.amount).toBe(1200);
    expect(result.currency).toBe("THB");
    expect(result.timestamp).toBe("2026-12-14T18:05:00+07:00");
  });

  it("calibrates confidence downward and emits explicit warning codes for missing required fields, low OCR confidence, and invalid QR CRC", () => {
    // Case 1: Missing both amount and transactionId despite high OCR confidence
    const missingBoth = parser.parseFromContext(
      makeOcrResult(
        `
KBZPay
Transfer From: Demo Sender
Transfer To: Demo Receiver
Transaction Time: 14/12/2026 10:35:22
`,
        0.96,
      ),
    );
    expect(missingBoth.amount).toBeNull();
    expect(missingBoth.transactionId).toBeNull();
    expect(missingBoth.confidence).toBeLessThanOrEqual(0.32);
    expect(missingBoth.warnings.some((w) => w.startsWith("[MISSING_AMOUNT]"))).toBe(true);
    expect(missingBoth.warnings.some((w) => w.startsWith("[MISSING_TRANSACTION_ID]"))).toBe(true);

    // Case 2: Low OCR confidence lowers score and emits [LOW_OCR_CONFIDENCE]
    const highOcr = parser.parseFromContext(makeOcrResult(KBZPAY_HAPPY_TEXT, 0.94));
    const lowOcr = parser.parseFromContext(makeOcrResult(KBZPAY_HAPPY_TEXT, 0.42));
    expect(lowOcr.confidence).toBeLessThan(highOcr.confidence - 0.2);
    expect(lowOcr.warnings.some((w) => w.startsWith("[LOW_OCR_CONFIDENCE]"))).toBe(true);

    // Case 3: Corrupted EMVCo QR CRC lowers confidence and emits [QR_CRC_INVALID]
    const validQr = buildSyntheticPromptPayQr({ amount: "250.50", ref: "PPREF20261214001" });
    const badQr = validQr.slice(0, -4) + "0000";
    const validQrRes = parser.parseFromContext(makeOcrResult(PROMPTPAY_HAPPY_TEXT, 0.9), {
      rawPayload: validQr,
      format: "emvco",
      emvco: parseEmvCoQr(validQr),
    });
    const badQrRes = parser.parseFromContext(makeOcrResult(PROMPTPAY_HAPPY_TEXT, 0.9), {
      rawPayload: badQr,
      format: "emvco",
      emvco: parseEmvCoQr(badQr),
    });
    expect(badQrRes.confidence).toBeLessThan(validQrRes.confidence - 0.15);
    expect(badQrRes.confidence).toBeLessThanOrEqual(0.72);
    expect(badQrRes.warnings.some((w) => w.startsWith("[QR_CRC_INVALID]"))).toBe(true);
  });

  it("normalizes Myanmar, Thai, and noisy Latin digits accurately in utility helpers", () => {
    expect(normalizeScriptDigits("၀၁၂၃၄၅၆၇၈၉")).toBe("0123456789");
    expect(normalizeScriptDigits("๐๑๒๓๔๕๖๗๘๙")).toBe("0123456789");
    expect(parseAmount("1,2S0.5O THB")).toBe(1250.5);
    expect(parseAmount("฿ ๓,๕๐๐.๒๕")).toBe(3500.25);
  });

  it("falls back to generic receipt parser for basic retail receipts", () => {
    const result = parser.parseFromContext(makeOcrResult(RETAIL_RECEIPT_TEXT, 0.88));

    expect(result.provider).toBe("unknown");
    expect(result.documentType).toBe("receipt");
    expect(result.transactionId).toBe("INV-2026-0042");
    expect(result.amount).toBe(12500);
    expect(result.currency).toBe("MMK");
    expect(result.receiverName).toBe("YANGON MART SUPERMARKET");
    expect(result.timestamp).toBe("2026-12-14T19:10:05+06:30");
    expect(result.confidence).toBeLessThanOrEqual(0.8);
  });

  it("parses CB Pay slip with Myanmar digits and noisy OCR", () => {
    const cbpaySlip = `
CB Pay
CB Bank
Transfer Successful
Amount: ၁၂၅,၀၀၀.၀၀ MMK
Fee: 0 MMK
Transaction Ref: CB2O26l226OOO1
From Account: Daw Mya
To Account: U Demo Merchant
Date/Time: 26/12/2026 09:45:10
`;
    const result = parser.parseFromContext(makeOcrResult(cbpaySlip, 0.91));

    expect(result.provider).toBe("cbpay");
    expect(result.documentType).toBe("payment_slip");
    expect(result.transactionId).toBe("CB202612260001");
    expect(result.amount).toBe(125000);
    expect(result.currency).toBe("MMK");
    expect(result.senderName).toBe("Daw Mya");
    expect(result.receiverName).toBe("U Demo Merchant");
    expect(result.timestamp).toBe("2026-12-26T09:45:10+06:30");
    expect(result.warnings).toEqual([]);
  });

  it("parses AYA Pay slip with multiline fields", () => {
    const ayapaySlip = `
AYA Pay
Payment Successful
Amount
85,500 Ks
Transaction ID
AYA9876543210
From
Ko Demo
To
SOE ELECTRONICS
Transaction Time
26-Dec-2026 11:20 AM
`;
    const result = parser.parseFromContext(makeOcrResult(ayapaySlip, 0.92));

    expect(result.provider).toBe("ayapay");
    expect(result.documentType).toBe("payment_slip");
    expect(result.transactionId).toBe("AYA9876543210");
    expect(result.amount).toBe(85500);
    expect(result.currency).toBe("MMK");
    expect(result.senderName).toBe("Ko Demo");
    expect(result.receiverName).toBe("SOE ELECTRONICS");
    expect(result.timestamp).toBe("2026-12-26T11:20:00+06:30");
    expect(result.warnings).toEqual([]);
  });

  it("parses K PLUS (Kasikornbank) slip with Thai BE date and bank-004 mini-QR", () => {
    const kplusSlip = `
K PLUS
โอนเงินสำเร็จ
26 ธ.ค. 2569 15:40
จาก: SOMCHAI DEMO
ไปยัง: BKK BOOKSHOP
จำนวนเงิน: 1,450.00 บาท
ค่าธรรมเนียม: 0.00 บาท
เลขที่รายการ: 016359154000APM00999
`;
    const qrPayload = buildSyntheticThaiSlipVerifyQr("004", "016359154000APM00999");
    const result = parser.parseFromContext(makeOcrResult(kplusSlip, 0.93), {
      rawPayload: qrPayload,
      format: "emvco",
      emvco: parseEmvCoQr(qrPayload),
    });

    expect(result.provider).toBe("kplus");
    expect(result.documentType).toBe("payment_slip");
    expect(result.transactionId).toBe("016359154000APM00999");
    expect(result.amount).toBe(1450);
    expect(result.currency).toBe("THB");
    expect(result.senderName).toBe("SOMCHAI DEMO");
    expect(result.receiverName).toBe("BKK BOOKSHOP");
    expect(result.timestamp).toBe("2026-12-26T15:40:00+07:00");
    expect(result.confidence).toBeGreaterThan(0.95);
    expect(result.warnings).toEqual([]);
  });

  it("parses SCB EASY slip with Thai digits and bank-014 mini-QR", () => {
    const scbSlip = `
SCB EASY
โอนเงินสำเร็จ
๒๖ ธ.ค. ๒๕๖๙ - ๑๖:๑๕
จาก: NATTAPONG DEMO
ไปยัง: SILOM BAKERY
จำนวนเงิน: ๓๒๐.๕๐ บาท
รหัสอ้างอิง: 20261226SCB00001234
`;
    const qrPayload = buildSyntheticThaiSlipVerifyQr("014", "20261226SCB00001234");
    const result = parser.parseFromContext(makeOcrResult(scbSlip, 0.91), {
      rawPayload: qrPayload,
      format: "emvco",
      emvco: parseEmvCoQr(qrPayload),
    });

    expect(result.provider).toBe("scbeasy");
    expect(result.documentType).toBe("payment_slip");
    expect(result.transactionId).toBe("20261226SCB00001234");
    expect(result.amount).toBe(320.5);
    expect(result.currency).toBe("THB");
    expect(result.senderName).toBe("NATTAPONG DEMO");
    expect(result.receiverName).toBe("SILOM BAKERY");
    expect(result.timestamp).toBe("2026-12-26T16:15:00+07:00");
    expect(result.confidence).toBeGreaterThan(0.95);
    expect(result.warnings).toEqual([]);
  });

  it("supports custom user-registered parsers via registerParser()", () => {
    const customParser: ProviderParser = {
      name: "uabpay",
      priority: 120,
      detect(ctx) {
        return /\bUAB\s*Pay\b/i.test(ctx.normalizedText) ? 0.95 : 0;
      },
      parse(ctx) {
        return {
          provider: "uabpay",
          documentType: "payment_slip",
          transactionId: "UAB-0001",
          amount: 10000,
          currency: "MMK",
          senderName: "Sender",
          receiverName: "Receiver",
          timestamp: "2026-12-14T12:00:00+06:30",
          qrPayload: ctx.qr?.rawPayload ?? null,
          confidence: 0.9,
          warnings: [],
        };
      },
    };

    registerParser(customParser);
    try {
      const customInstance = createParser();
      const result = customInstance.parseFromContext(makeOcrResult("UAB Pay\nTransfer Complete"));
      expect(result.provider).toBe("uabpay");
      expect(result.transactionId).toBe("UAB-0001");
      expect(result.amount).toBe(10000);
    } finally {
      unregisterParser("uabpay");
    }
  });
});
