import nodemailer from "nodemailer";
import { fileExtension } from "./util.js";
import { config } from "./config.js";

const { maxBytes, maxAttachments: maxAttachmentsPerEmail } = config;

// Create reusable transporter object using the default SMTP transport
const transporter = nodemailer.createTransport({
  ...config.smtp,
  secure: false
});

export type Attachment = { filename: string; content: Buffer; contentType?: string; };

/**
 * Packs items into batches based on size and attachment limits.
 * @param items Items to pack into batches
 * @returns An array of batches, each containing a subset of the original items
 */
export function packBatches<T extends Attachment>(items: T[]): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let total = 0;

  for (const it of items) {
    const size = it.content.byteLength;
    const wouldExceed = total + size > maxBytes || (current.length + 1) > maxAttachmentsPerEmail;

    if (wouldExceed && current.length > 0) {
      batches.push(current);
      current = [];
      total = 0;
    }
    if (size > maxBytes) {
      // Single huge item: still send alone
      batches.push([it]);
      continue;
    }
    current.push(it);
    total += size;
  }
  if (current.length) batches.push(current);
  return batches;
}

/**
 * Sends a batch of email attachments.
 * @param attachments Attachments to send
 * @param batchIndex The index of the current batch
 * @param totalBatches The total number of batches
 * @returns A promise that resolves when the email is sent
 */
export async function sendBatch(recipient: string, attachments: Attachment[], batchIndex: number, totalBatches: number) {
  const subject = totalBatches > 1
    ? `New photos for your Skylight (Batch ${batchIndex + 1} of ${totalBatches})`
    : `New photos for your Skylight`;

  const sizeMB = (attachments.reduce((n, a) => n + a.content.byteLength, 0) / (1024 * 1024)).toFixed(1);

  if (config.dryRun) {
    console.log(`[DRY_RUN] Would send: ${attachments.length} attachments, ~${sizeMB} MB, subject="${subject}" to=${recipient}`);
    return;
  }

  await transporter.sendMail({
    from: config.from,
    to: recipient,
    subject,
    text: `Enjoy the latest photos! This email contains ${attachments.length} images (~${sizeMB} MB).`,
    attachments: attachments.map(a => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType || `image/${fileExtension(a.filename).toLowerCase() === "png" ? "png" : "jpeg"}`
    }))
  });

  console.log(`Sent batch ${batchIndex + 1}/${totalBatches} to ${recipient}: ${attachments.length} files, ~${sizeMB} MB`);
}
