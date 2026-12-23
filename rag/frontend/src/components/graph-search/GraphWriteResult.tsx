import { Banner, FormStatus } from "@production-ready/ui";
import { t } from "@/lib/i18n";

/**
 * Graph の訂正・関係の追加の保存の結果。図の全画面（Fullscreen API）では body 直下の Toast が見えないので、
 * 編集の面の中に出す。公開の後は次の操作（図の表示し直し）の案内なので info の枠にする（#7068）。
 */
export function GraphWriteResult({ draft }: { draft: boolean }) {
  return draft ? <FormStatus tone="success" message={t("graph.draftSaved")} />
    : <Banner severity="info" title={t("graph.editSaved")} />;
}
