import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { ParsedSlipSchema, validateParsedSlip } from "../src/schema.js";

const VALID_SLIP = {
  provider: "kbzpay",
  documentType: "payment_slip" as const,
  transactionId: "01003568123456789012",
  amount: 50000,
  currency: "MMK" as const,
  senderName: "Demo Sender",
  receiverName: "Demo Receiver",
  timestamp: "2026-12-14T10:35:22+06:30",
  qrPayload: null,
  confidence: 0.95,
  warnings: [],
};

describe("ParsedSlipSchema", () => {
  it("accepts a valid payment slip object", () => {
    const parsed = validateParsedSlip(VALID_SLIP);
    expect(parsed).toEqual(VALID_SLIP);
  });

  it("rejects unsupported currency codes", () => {
    expect(() =>
      validateParsedSlip({
        ...VALID_SLIP,
        currency: "EUR",
      }),
    ).toThrow(ZodError);
  });

  it("rejects negative amounts", () => {
    expect(() =>
      validateParsedSlip({
        ...VALID_SLIP,
        amount: -100,
      }),
    ).toThrow(ZodError);
  });

  it("rejects confidence outside [0, 1]", () => {
    expect(() =>
      validateParsedSlip({
        ...VALID_SLIP,
        confidence: 1.25,
      }),
    ).toThrow(ZodError);

    expect(() =>
      validateParsedSlip({
        ...VALID_SLIP,
        confidence: -0.1,
      }),
    ).toThrow(ZodError);
  });

  it("rejects non-ISO-8601 timestamps", () => {
    expect(() =>
      validateParsedSlip({
        ...VALID_SLIP,
        timestamp: "14/12/2026 10:35:22",
      }),
    ).toThrow(ZodError);
  });

  it("rejects unknown extra properties in strict mode", () => {
    const result = ParsedSlipSchema.safeParse({
      ...VALID_SLIP,
      unexpectedField: "should-fail",
    });
    expect(result.success).toBe(false);
  });
});
