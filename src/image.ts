import sharp from "sharp";
import { config } from "./config.js";

/**
 * Converts an image buffer to a JPEG buffer with specific settings.
 * @param input The input image buffer.
 * @returns The processed JPEG buffer.
 */
export async function toFrameJpeg(input: Buffer): Promise<Buffer> {
  let img = sharp(input, { unlimited: false });

  // Resize to fit within target frame; keep aspect; no upscaling
  img = img.resize({
    width: config.width,
    height: config.height,
    fit: "inside",
    withoutEnlargement: true
  });

  // Preserve the existing conversion behavior. See the STRIP_METADATA note in README.
  if (config.stripMetadata) img = img.withMetadata({ orientation: undefined });
  return img.jpeg({ quality: config.quality, mozjpeg: true }).toBuffer();
}
