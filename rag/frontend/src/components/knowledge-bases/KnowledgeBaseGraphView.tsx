import { useState } from "react";
import { Network } from "lucide-react";
import { Disclosure } from "@production-ready/ui";
import { WikiWorkspace } from "@production-ready/system-settings/rag-screens/wiki-search/WikiSearchClient";
import { t } from "@/lib/i18n";

export function KnowledgeBaseGraphView({ knowledgeBaseId, name }: { knowledgeBaseId: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      surface="sunken"
      summary={t("wiki.graph.title")}
      description={t("wiki.graph.hint")}
      icon={Network}
      open={open}
      onOpenChange={setOpen}
      data-testid="wiki-graph-disclosure"
    >
      {open && (
        <WikiWorkspace kbName={name} key={knowledgeBaseId} knowledgeBaseId={knowledgeBaseId} />
      )}
    </Disclosure>
  );
}
