import QRCode from "qrcode";
import sharp from "sharp";

/**
 * Generates a standalone scannable QR PNG buffer for tests.
 */
export async function generateQrPngBuffer(payload: string, width = 320): Promise<Buffer> {
  return QRCode.toBuffer(payload, {
    type: "png",
    width,
    margin: 4,
    errorCorrectionLevel: "M",
  });
}

export interface SlipCanvasOptions {
  canvasWidth?: number;
  canvasHeight?: number;
  qrWidth?: number;
  qrLeft?: number;
  qrTop?: number;
  /** Optional tint/opacity reduction to simulate faint or low-contrast slip QRs */
  lowContrast?: boolean;
}

/**
 * Generates a synthetic slip canvas with a QR code placed at configurable
 * coordinates (default: lower-right corner like Thai bank PromptPay slips).
 */
export async function generateSyntheticSlipImageWithQr(
  payload: string,
  options: SlipCanvasOptions = {},
): Promise<Buffer> {
  const canvasWidth = options.canvasWidth ?? 600;
  const canvasHeight = options.canvasHeight ?? 1000;
  const qrWidth = options.qrWidth ?? 240;
  const qrLeft = options.qrLeft ?? 320;
  const qrTop = options.qrTop ?? 680;

  let qrBuffer = await generateQrPngBuffer(payload, qrWidth);

  if (options.lowContrast) {
    // Compress dynamic range into light gray to test contrast-enhanced QR fallback
    qrBuffer = await sharp(qrBuffer).linear(0.35, 145).png().toBuffer();
  }

  return sharp({
    create: {
      width: canvasWidth,
      height: canvasHeight,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .composite([
      {
        input: qrBuffer,
        left: qrLeft,
        top: qrTop,
      },
    ])
    .png()
    .toBuffer();
}

/**
 * Generates a plain blank PNG buffer (no QR) for preprocessing/pipeline tests.
 */
export async function generatePlainImageBuffer(width = 400, height = 600): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 240, g: 242, b: 245 },
    },
  })
    .png()
    .toBuffer();
}
