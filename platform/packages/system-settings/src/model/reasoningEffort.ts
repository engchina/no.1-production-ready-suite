import type { SelectFieldOption } from "@production-ready/ui";

import { t } from "./messages";
import { ENTERPRISE_AI_REASONING_EFFORTS, type EnterpriseAiReasoningEffort } from "./types";

/**
 * 推論の量の選択肢（#1425）。none / low / medium / high の 4 つで、既定は low。
 * none は「送らない」（`reasoning` を送らない）と分かるように書く。ほかは API の語のまま出し、
 * 意味は表の下の説明に書く（表の列が狭いため）。
 * 製品のほかの設定（RAG の Graph の構築。#7024）も同じ選択肢を使う。
 */
export const REASONING_EFFORT_OPTIONS: readonly SelectFieldOption<EnterpriseAiReasoningEffort>[] =
  ENTERPRISE_AI_REASONING_EFFORTS.map((effort) => ({
    value: effort,
    label:
      effort === "none"
        ? t("settings.model.enterprise.reasoningEffort.none")
        : effort,
  }));
