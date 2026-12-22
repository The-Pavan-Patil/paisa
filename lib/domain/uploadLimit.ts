/** The most one statement upload may be. Vercel answers 413 with a page, not JSON, a little above 4.5 MB. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

export const TOO_BIG_MESSAGE = "This file is over 4 MB. Export a shorter date range.";

/** What to tell the owner when the upload answer is not the JSON the app sends. */
export function uploadFailureMessage(status: number): string {
  return status === 413 ? TOO_BIG_MESSAGE : `Upload failed (status ${status}). Try again.`;
}
