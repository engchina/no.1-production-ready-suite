import type { ReportSource } from "@/lib/api";
import { t } from "@/lib/i18n";

/**
 * 集計元の説明（#794）。利用状況・フィードバックは、Oracle の構成では保存した Run の履歴
 * （`AGENT_RUN_FACTS`）を、memory / file の構成ではバックエンドのメモリにある Run を集計する。
 * 履歴を集計するときは利用者が誤らないので何も出さず、メモリのときだけ再起動で欠けることを出す（#6268。D-6264）。
 */
export function ReportSourceNote({ source }: { source: ReportSource }) {
  if (source === "history") return null;
  return (
    <p className="text-xs text-fg-muted" data-testid="report-source" data-source={source}>
      {t("report.source.memory")}
    </p>
  );
}
