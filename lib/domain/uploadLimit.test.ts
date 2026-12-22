import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, TOO_BIG_MESSAGE, uploadFailureMessage } from "./uploadLimit";

describe("upload limit", () => {
  it("is 4 MB", () => {
    expect(MAX_UPLOAD_BYTES).toBe(4 * 1024 * 1024);
  });
  it("explains a 413 with the size message", () => {
    expect(uploadFailureMessage(413)).toBe("This file is over 4 MB. Export a shorter date range.");
    expect(TOO_BIG_MESSAGE).toBe(uploadFailureMessage(413));
  });
  it("names the status of any other failure", () => {
    expect(uploadFailureMessage(502)).toBe("Upload failed (status 502). Try again.");
  });
});
