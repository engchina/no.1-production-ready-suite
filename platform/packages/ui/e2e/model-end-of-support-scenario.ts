/**
 * 登録モデルのサポート終了日と、後継への切り替えの API の代わり（3 製品の e2e が共通で使う。#7235）。
 * 値はすべて合成。`@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
interface MockRoute {
  request(): { url(): string; method(): string; postDataJSON(): unknown };
  fulfill(response: { json: unknown }): Promise<void>;
}
interface MockPage {
  route(url: string, handler: (route: MockRoute) => Promise<void>): Promise<unknown>;
}

export interface MockModelUsage {
  kind: string;
  kind_label: string;
  id: string;
  name: string;
  model_id: string;
  registered: boolean;
  blocked_reason: string;
  switch_note: string;
}

export const OLD_MODEL = "model-a";
export const NEW_MODEL = "model-c";

const model = (id: string, name: string, end: string | null, vision = false) => ({
  model_id: id,
  display_name: name,
  vision_enabled: vision,
  chat_selectable: false,
  connection_id: "primary",
  reasoning_effort: "low",
  max_input_tokens: 128000,
  max_output_tokens: 32768,
  image_input_tokens: null,
  end_of_support_date: end,
});

/**
 * 今日は 2027-01-01。モデル A は期限切れ、B は 90 日前、C は終了日なし。`usages` は製品の中の参照で、
 * `failOnce` の ID は 1 回目の切り替えだけ失敗する。
 */
export async function mockModelEndOfSupport(
  page: MockPage,
  {
    usages = [],
    restricted = [],
    failOnce = [],
  }: { usages?: MockModelUsage[]; restricted?: string[]; failOnce?: string[] } = {},
) {
  const received = { switches: [] as Record<string, unknown>[], saved: [] as Record<string, unknown>[] };
  const failing = new Set(failOnce);
  let current = usages;
  let defaults = { text: OLD_MODEL, vision: "model-b", judge: "" };
  let models = [
    model(OLD_MODEL, "モデル A", "2026-12-31"),
    model("model-b", "モデル B", "2027-04-01", true),
    model(NEW_MODEL, "モデル C", null),
  ];
  const settings = () => ({
    settings: {
      enterprise_ai: {
        connections: [
          {
            connection_id: "primary",
            endpoint: "https://primary.example/openai/v1",
            project_ocid: "",
            api_key: "",
            has_api_key: true,
            clear_api_key: false,
          },
        ],
        models,
        default_text_model_id: defaults.text,
        default_vision_model_id: defaults.vision,
        default_judge_model_id: defaults.judge,
        api_path: "/responses",
        vlm_input_mode: "auto",
        text_payload_template: "",
        vision_payload_template: "",
        text_response_path: "",
        vision_response_path: "",
        timeout_seconds: 60,
        max_retries: 3,
      },
      generative_ai: {
        embedding_model: "cohere.embed-v4.0",
        embedding_dim: 1536,
        rerank_model: "cohere.rerank-v4.0-fast",
      },
    },
    model_settings_file: "model-settings.json",
    source: "runtime",
    secret_source: "environment",
    legacy_secret_detected: false,
    revision: `r-${received.switches.length}-${received.saved.length}`,
    default_image_input_tokens: 1792,
    default_image_input_tokens_source_url: "https://docs.example/image-input-tokens",
    default_anthropic_endpoint: "https://messages.example",
    today: "2027-01-01",
  });
  const allUsages = (): MockModelUsage[] => [
    {
      kind: "default_model",
      kind_label: "全体の既定",
      id: "default_text_model_id",
      name: "既定のテキストモデル",
      model_id: defaults.text,
      registered: true,
      blocked_reason: "",
      switch_note: "全体の既定は、3 製品で共有しています。",
    },
    ...current,
  ];
  await page.route("**/api/settings/model**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (data: unknown) => route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
    if (url.pathname.endsWith("/usages/switch")) {
      const body = request.postDataJSON() as {
        model_id: string;
        successor_model_id: string;
        items: { kind: string; id: string; model_id: string }[];
      };
      received.switches.push(body);
      const results = body.items.map((item) => {
        const failed = failing.delete(item.id);
        return { ...item, status: failed ? "failed" : "switched", message: failed ? "ほかの操作で変更されています。" : "" };
      });
      const switched = new Set(results.filter((item) => item.status === "switched").map((item) => item.id));
      current = current.map((item) => (switched.has(item.id) ? { ...item, model_id: body.successor_model_id, registered: true } : item));
      if (switched.has("default_text_model_id")) defaults = { ...defaults, text: body.successor_model_id };
      await json({ results });
    } else if (url.pathname.endsWith("/usages")) {
      const target = url.searchParams.get("model_id");
      await json({
        items: allUsages().filter((item) => item.model_id === target || !item.registered),
        restricted_labels: restricted,
      });
    } else {
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as { enterprise_ai: { models: typeof models } };
        received.saved.push(body);
        models = body.enterprise_ai.models;
      }
      await json(settings());
    }
  });
  return received;
}
