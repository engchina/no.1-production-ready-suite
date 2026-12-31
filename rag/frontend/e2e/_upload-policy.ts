import type { Page } from "@playwright/test";

import { ACCEPTED_UPLOAD_TYPES } from "@production-ready/system-settings/rag-screens/lib/upload-selection";
import { apiEnvelope } from "./_helpers";

export async function mockUploadPolicy(
  page: Page,
  allowedContentTypes = [
    ...ACCEPTED_UPLOAD_TYPES.split(",").filter((type) => !type.startsWith(".")),
    "application/octet-stream",
  ],
  { maxBytes = 100 * 1024 * 1024, maxFiles = 100 } = {},
) {
  await page.route("**/api/documents/upload-policy", (route) =>
    route.fulfill({
      json: apiEnvelope({ allowed_content_types: allowedContentTypes, max_bytes: maxBytes, max_files: maxFiles }),
    }),
  );
}
