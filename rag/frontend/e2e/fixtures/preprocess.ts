import type { Page } from "@playwright/test";

type PreprocessOverrides = { profile?: string; service_enabled?: boolean };

export function preprocessEnvelope(overrides: PreprocessOverrides = {}) {
  const profile = overrides.profile ?? "passthrough";
  const serviceEnabled = overrides.service_enabled ?? false;
  const specs: {
    name: string;
    origin: string;
    recommended_for: string[];
    in_process: boolean;
    requires_service: boolean;
  }[] = [
    { name: "passthrough", origin: "baseline_no_conversion", recommended_for: ["any"], in_process: true, requires_service: false },
    { name: "office_to_pdf", origin: "libreoffice_headless", recommended_for: ["office"], in_process: false, requires_service: true },
    { name: "csv_to_jsonl", origin: "no1_csv2json_records", recommended_for: ["csv"], in_process: false, requires_service: true },
    { name: "excel_to_jsonl", origin: "no1_excel2json_records", recommended_for: ["excel"], in_process: false, requires_service: true },
    { name: "word_to_jsonl", origin: "libreoffice_python_docx_records", recommended_for: ["word"], in_process: false, requires_service: true },
  ];
  return {
    data: {
      profile,
      service_enabled: serviceEnabled,
      service_url: "http://preprocess-office-to-pdf:8000",
      canonical_artifact_prefix: "artifacts/canonical",
      profiles: specs.map((spec) => ({
        ...spec,
        selected: spec.name === profile,
        available: spec.in_process || serviceEnabled,
      })),
      config_source: "runtime",
    },
    error_messages: [],
    warning_messages: [],
  };
}

export async function mockPreprocessSettings(page: Page) {
  await page.route("**/api/settings/preprocess", async (route) => {
    await route.fulfill({ json: preprocessEnvelope() });
  });
}
