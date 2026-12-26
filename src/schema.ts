import { z } from "zod";

export const KnownProviderSchema = z.enum([
  "kbzpay",
  "wavepay",
  "cbpay",
  "ayapay",
  "promptpay",
  "kplus",
  "scbeasy",
  "unknown",
]);

export const ProviderSchema = z.union([KnownProviderSchema, z.string().min(1)]);

export const DocumentTypeSchema = z.enum(["payment_slip", "receipt", "unknown"]);

export const CurrencySchema = z.enum(["MMK", "THB", "USD"]).nullable();

export const PreprocessDiagnosticsSchema = z
  .object({
    originalWidth: z.number().int().positive(),
    originalHeight: z.number().int().positive(),
    outputWidth: z.number().int().positive(),
    outputHeight: z.number().int().positive(),
    scaleFactor: z.number().positive(),
    upscaled: z.boolean(),
    downscaled: z.boolean(),
    grayscale: z.boolean(),
    normalized: z.boolean(),
    sharpened: z.boolean(),
    denoised: z.boolean(),
    thresholdApplied: z.boolean(),
    extractedRegions: z.array(z.string()),
    durationMs: z.number().nonnegative(),
  })
  .strict();

export const QrPassAttemptSchema = z
  .object({
    name: z.string().min(1),
    width: z.number().int().nonnegative(),
    height: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
    matched: z.boolean(),
    error: z.string().optional(),
  })
  .strict();

export const QrDiagnosticsSchema = z
  .object({
    attempted: z.boolean(),
    strategy: z.enum(["auto", "full_only", "regions_only", "skipped"]),
    matchedPass: z.string().nullable(),
    passesAttempted: z.number().int().nonnegative(),
    totalDurationMs: z.number().nonnegative(),
    passes: z.array(QrPassAttemptSchema),
  })
  .strict();

export const ParsedSlipDiagnosticsSchema = z
  .object({
    rawText: z.string(),
    ocrConfidence: z.number().min(0).max(1),
    detectedProviderScore: z.number().min(0).max(1),
    ocrEngine: z.string().optional(),
    languages: z.array(z.string()).optional(),
    processingTimeMs: z.number().nonnegative().optional(),
    ocrDurationMs: z.number().nonnegative().optional(),
    preprocess: PreprocessDiagnosticsSchema.optional(),
    qr: QrDiagnosticsSchema.optional(),
    qrFormat: z.enum(["emvco", "raw"]).nullable().optional(),
    emvco: z
      .object({
        isPromptPay: z.boolean(),
        isThaiSlipVerify: z.boolean(),
        promptPayId: z.string().nullable(),
        bankCode: z.string().nullable(),
        transactionRef: z.string().nullable(),
        merchantName: z.string().nullable(),
        countryCode: z.string().nullable(),
        currency: CurrencySchema,
        amount: z.number().nullable(),
        crcValid: z.boolean(),
      })
      .nullable()
      .optional(),
  })
  .strict();

export const ParsedSlipSchema = z
  .object({
    provider: ProviderSchema,
    documentType: DocumentTypeSchema,
    transactionId: z.string().min(1).nullable(),
    amount: z.number().finite().nonnegative().nullable(),
    currency: CurrencySchema,
    senderName: z.string().min(1).nullable(),
    receiverName: z.string().min(1).nullable(),
    timestamp: z.string().datetime({ offset: true }).nullable(),
    qrPayload: z.string().min(1).nullable(),
    confidence: z.number().min(0).max(1),
    warnings: z.array(z.string()),
    diagnostics: ParsedSlipDiagnosticsSchema.optional(),
  })
  .strict();

export function validateParsedSlip(data: unknown): z.infer<typeof ParsedSlipSchema> {
  return ParsedSlipSchema.parse(data);
}
