import { Button, Card, CardContent, EmptyState } from "@production-ready/ui";
import { Plus } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { useRagAdminScreen } from "../lib/admin-screens";
import { t } from "../lib/i18n";

/** 使える検索・回答プロファイルが 1 件も無いときの案内（RAG 検索・Wiki 検索・Graph 検索。#6243）。 */
export function SearchAnswerProfileRequired() {
  const navigate = useNavigate();
  const profiles = useRagAdminScreen("searchAnswerProfiles");
  return (
    <Card>
      <CardContent className="pt-5">
        <EmptyState
          title={t(profiles ? "search.searchAnswerProfileRequired.title" : "search.searchAnswerProfileRequired.askTitle")}
          hint={t(profiles ? "search.searchAnswerProfileRequired.hint" : "search.searchAnswerProfileRequired.askHint")}
          action={
            profiles ? (
              <Button onClick={() => navigate(`${profiles}?id=new`)} icon={Plus}>
                {t("search.searchAnswerProfileRequired.cta")}
              </Button>
            ) : undefined
          }
        />
      </CardContent>
    </Card>
  );
}
