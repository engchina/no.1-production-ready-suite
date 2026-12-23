import { useState } from "react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Tabs,
} from "@production-ready/ui";

import { t } from "@/lib/i18n";
import { confirmPendingLeave } from "@/lib/leave-guard";
import { ApprovedFaqManager } from "./ApprovedFaqManager";
import { RuntimeKnowledgeManager, runtimeKindLabel } from "./RuntimeKnowledgeManager";
import { SupportGuideManager } from "./SupportGuideManager";

type KnowledgeTab = "approvedFaq" | "terms" | "supportGuides";

/** 検索・回答プロファイル単位の知識(登録済み Q&A・用語・同義語・業務ガイド)。編集中の検索・回答プロファイルにだけ表示する。 */
export function SearchAnswerProfileKnowledgePanel({
  searchAnswerProfileId,
}: {
  searchAnswerProfileId: string;
}) {
  // よく使う Approved FAQ を先頭・既定のタブにする(#636)。
  const [tab, setTab] = useState<KnowledgeTab>("approvedFaq");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("searchAnswerProfiles.knowledge.title")}</CardTitle>
        <CardDescription>
          {t("searchAnswerProfiles.knowledge.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Tabs
          idPrefix="search-answer-profile-knowledge"
          ariaLabel={t("searchAnswerProfiles.knowledge.title")}
          value={tab}
          onChange={async (value) => {
            // 業務ガイドは編集中の入力が多いので、タブを離れる前に未保存の変更を確かめる。
            if (!(await confirmPendingLeave())) return;
            setTab(value as KnowledgeTab);
          }}
          // 最初の主な利用段階の順。分岐や後の再利用で実行する段階は変わる。
          items={[
            { id: "approvedFaq", label: t("searchAnswerProfiles.faq.title") },
            { id: "terms", label: runtimeKindLabel() },
            { id: "supportGuides", label: t("supportGuides.title") },
          ]}
        />
        <div
          role="tabpanel"
          id={`search-answer-profile-knowledge-panel-${tab}`}
          aria-labelledby={`search-answer-profile-knowledge-tab-${tab}`}
        >
          {tab === "approvedFaq" ? (
            <ApprovedFaqManager searchAnswerProfileId={searchAnswerProfileId} />
          ) : tab === "supportGuides" ? (
            <SupportGuideManager searchAnswerProfileId={searchAnswerProfileId} />
          ) : (
            <RuntimeKnowledgeManager searchAnswerProfileId={searchAnswerProfileId} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}
