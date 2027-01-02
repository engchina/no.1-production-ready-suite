import { useSearchParams } from "react-router-dom";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Tabs,
} from "@production-ready/ui";

import { t } from "@/lib/i18n";
import { EDITOR_GUIDE_PARAM, EDITOR_TAB_PARAM } from "@/lib/editor-route";
import { confirmPendingLeave } from "@/lib/leave-guard";
import { ApprovedFaqManager } from "./ApprovedFaqManager";
import { RuntimeKnowledgeManager, runtimeKindLabel } from "./RuntimeKnowledgeManager";
import { SupportGuideManager } from "./SupportGuideManager";

const KNOWLEDGE_TABS = ["approvedFaq", "terms", "guides"] as const;

/** 検索・回答プロファイル単位の知識(登録済み Q&A・用語・同義語・業務ガイド)。編集中の検索・回答プロファイルにだけ表示する。 */
export function SearchAnswerProfileKnowledgePanel({
  searchAnswerProfileId,
}: {
  searchAnswerProfileId: string;
}) {
  // よく使う Approved FAQ を先頭・既定のタブにする(#636)。
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = KNOWLEDGE_TABS.find((id) => id === searchParams.get(EDITOR_TAB_PARAM)) ?? "approvedFaq";
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("searchAnswerProfiles.knowledge.title")}</CardTitle>
        <CardDescription>
          {t("searchAnswerProfiles.knowledge.description")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs
          idPrefix="search-answer-profile-knowledge"
          ariaLabel={t("searchAnswerProfiles.knowledge.title")}
          value={tab}
          onChange={async (value) => {
            // 業務ガイドは編集中の入力が多いので、タブを離れる前に未保存の変更を確かめる。
            if (!(await confirmPendingLeave())) return;
            setSearchParams(
              (current) => {
                const next = new URLSearchParams(current);
                next.set(EDITOR_TAB_PARAM, value);
                next.delete(EDITOR_GUIDE_PARAM);
                return next;
              },
              { replace: true },
            );
          }}
          // 最初の主な利用段階の順。分岐や後の再利用で実行する段階は変わる。
          items={[
            { id: "approvedFaq", label: t("searchAnswerProfiles.faq.title") },
            { id: "terms", label: runtimeKindLabel() },
            { id: "guides", label: t("supportGuides.title") },
          ]}
        />
        <div
          role="tabpanel"
          id={`search-answer-profile-knowledge-panel-${tab}`}
          aria-labelledby={`search-answer-profile-knowledge-tab-${tab}`}
        >
          {tab === "approvedFaq" ? (
            <ApprovedFaqManager searchAnswerProfileId={searchAnswerProfileId} />
          ) : tab === "guides" ? (
            <SupportGuideManager searchAnswerProfileId={searchAnswerProfileId} />
          ) : (
            <RuntimeKnowledgeManager searchAnswerProfileId={searchAnswerProfileId} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}
