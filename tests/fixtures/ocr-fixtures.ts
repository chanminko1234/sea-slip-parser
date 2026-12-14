import { computeCrc16Ccitt } from "../../src/qr/emvco.js";
import type { OcrResult } from "../../src/types.js";

function tlv(tag: string, value: string): string {
  return `${tag}${String(value.length).padStart(2, "0")}${value}`;
}

/**
 * Builds a synthetic, CRC-valid EMVCo Thai PromptPay Merchant QR payload.
 */
export function buildSyntheticPromptPayQr(options?: {
  promptPayId?: string;
  amount?: string;
  merchantName?: string;
  ref?: string;
}): string {
  const promptPayId = options?.promptPayId ?? "0066810000000";
  const amount = options?.amount ?? "250.50";
  const merchantName = options?.merchantName ?? "DEMO COFFEE SHOP";
  const ref = options?.ref ?? "PPREF20261214001";

  const mai29 = tlv("00", "A000000677010111") + tlv("01", promptPayId);
  const add62 = tlv("05", ref);

  const body =
    tlv("00", "01") +
    tlv("01", "12") +
    tlv("29", mai29) +
    tlv("53", "764") +
    tlv("54", amount) +
    tlv("58", "TH") +
    tlv("59", merchantName) +
    tlv("60", "BANGKOK") +
    tlv("62", add62) +
    "6304";

  return body + computeCrc16Ccitt(body);
}

/**
 * Builds a synthetic, CRC-valid Thai Bank Mini-QR Slip Verification payload.
 */
export function buildSyntheticThaiSlipVerifyQr(
  bankCode = "004",
  transactionRef = "016348143022BOR00123",
): string {
  const sub00 = tlv("00", "000001") + tlv("01", bankCode) + tlv("02", transactionRef);
  const body = tlv("00", sub00) + tlv("51", "TH") + "9104";
  return body + computeCrc16Ccitt(body);
}

export function makeOcrResult(text: string, confidence = 0.92): OcrResult {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({
      text: line,
      confidence,
    }));

  return {
    text,
    lines,
    words: [],
    confidence,
    engine: "mock-ocr",
    languages: ["eng", "mya", "tha"],
  };
}

export const KBZPAY_HAPPY_TEXT = `
KBZPay
Payment Successful
-50,000.00 Ks
Transaction Time: 14/12/2026 10:35:22
Transaction No: 01003568123456789012
Transfer From: Demo Sender
Transfer To: Demo Receiver
Notes: Lunch
`;

export const KBZPAY_NOISY_TEXT = `
KBZ Pay
Transfer Successful
-1,25O,OOO.5O Ks
Transaction Time: 14/12/2026 09:15:00
Trans No: O1OO3568l23456789Ol2
Transfer From: Mg Demo
Transfer To: Ma Test
`;

export const WAVEPAY_HAPPY_TEXT = `
WavePay
Send Money Successful
Amount: 25,500 Ks
Fee: 0 Ks
Transaction ID: WP9876543210
From: Synthetic User A
To: Synthetic User B
Date & Time: 14-Dec-2026 02:45 PM
`;

export const WAVEPAY_NOISY_TEXT = `
Wave Money
Send Money
Fee: 0 Ks
Amount: 75,OOO Ks
Txn ID: 98765432lO
From: User One
Send To: User Two
Date: 14/12/2026 16:20
`;

export const PROMPTPAY_HAPPY_TEXT = `
K PLUS
PromptPay
โอนเงินสำเร็จ
14 ธ.ค. 2569 - 14:30
From: SOMCHAI DEMO
To: DEMO COFFEE SHOP
Amount: 250.50 THB
Transaction ID: 016348143022BOR00123
`;

export const PROMPTPAY_NOISY_TEXT = `
PromptPay
Transfer Successful
14 Dec 2026 - 18:05
From: Alice Demo
To: Bob Merchant
จำนวนเงิน: 1,2OO.OO บาท
Ref No: PP2O26l2l4999
`;

export const RETAIL_RECEIPT_TEXT = `
YANGON MART SUPERMARKET
RECEIPT
Receipt No: INV-2026-0042
Date: 2026-12-14 19:10:05
Item A x2        8,000
Item B x1        4,500
Subtotal:       12,500 Ks
Grand Total:    12,500 Ks
THANK YOU
`;
