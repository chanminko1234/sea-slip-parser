# Contributing to `@chanminko/sea-slip-parser`

Thank you for contributing! This guide covers how to add new Southeast Asian payment slip or bank parsers cleanly while keeping the repository free of personal data.

## Strict Privacy Rule (Zero Real Slips)

- **NEVER** commit real personal payment slip screenshots, real customer names, real phone numbers, real account numbers, real transaction IDs, or live QR payloads anywhere in `src/`, `tests/`, `README.md`, or commit history.
- Keep private test images and ground-truth JSON files strictly inside `local-samples/` (gitignored).
- All unit tests and fixtures in `tests/` **must** use anonymized synthetic text and synthetically generated QR images (e.g., dummy names like `"Daw Mya"` or `"Somchai Demo"`, synthetic transaction IDs, and synthetic timestamps).

## Adding a New Provider Parser

1. **Create a modular parser file** in `src/parsers/<provider>.ts` implementing `ProviderParser`:
   - `name`: lowercase provider identifier (e.g. `"truemoney"`, `"uabpay"`).
   - `priority`: optional tie-breaker priority (`100` for standard providers).
   - `detect(ctx)`: returns a deterministic `0..1` score based on OCR keywords and/or `ctx.qr?.emvco` metadata. Avoid false positives against other providers (e.g. generic `promptpay`).
   - `parse(ctx)`: returns a `ParsedSlipDraft` validated by `ParsedSlipSchema`.
2. **Use shared hardening utilities** from `src/parsers/utils.ts`:
   - `normalizeScriptDigits()` and `parseAmount()` for Myanmar (`၀-၉`), Thai (`๐-٩`), and noisy Latin digits (`O`/`0`, `l`/`I`/`1`, `S`/`5`).
   - `cleanPartyName()` for sender/receiver names (never apply numeric OCR lookalike replacements to party names).
   - `extractLabeledValue()` for inline and multiline label-to-value layouts.
   - `parseTimestampToIso()` for ISO-8601 output (including Thai Buddhist Era conversion).
   - `computeConfidence()` with calibrated required-field ceilings and structured warning codes (`[MISSING_AMOUNT]`, `[MISSING_TRANSACTION_ID]`, `[MISSING_TIMESTAMP]`, `[MISSING_RECEIVER]`, `[CURRENCY_INFERRED]`, `[LOW_OCR_CONFIDENCE]`, `[QR_CRC_INVALID]`).
   - Never overwrite verified QR fields (`ctx.qr?.emvco?.transactionRef`) with noisy OCR text.
3. **Register & export the parser**:
   - Add it to `defaultRegistry` and exports in `src/parsers/index.ts`.
   - Add the provider name to `KnownProviderSchema` in `src/schema.ts`.
   - Re-export the parser from `src/index.ts` and update CLI help text in `src/cli.ts`.
4. **Write anonymized synthetic unit tests**:
   - Add happy-path, noisy OCR, multiline, and warning/confidence tests in `tests/parsers.test.ts` (and `tests/fixtures/ocr-fixtures.ts` as needed).
5. **Update docs**:
   - Document the new provider in `README.md` and `CHANGELOG.md`.

## Required Verification Gate

Before opening a pull request, ensure all checks pass cleanly:

```bash
npm run typecheck
npm run build
npm test
npm pack --dry-run
```

Confirm `git status` shows no private images, `local-samples/`, `.env*`, or `*.local.json` files.
