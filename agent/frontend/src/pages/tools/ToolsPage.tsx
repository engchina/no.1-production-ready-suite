import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ListToolbar,
  MarkdownText,
  TableSkeleton,
  PageHeader,
  Section,
  StatusBadge,
  type DataTableColumn,
  PageBody,
  RowTitleButton,
} from "@production-ready/ui";
import { agentApi, type ToolDefinition } from "@/lib/api";
import { AgentSplitPane } from "@/components/EntityLayout";
import { PagedDataTable, QueryState } from "@/components/ListViews";
import {
  ListSearchField,
  listCount,
  matchesSearch,
  NoMatchState,
  useListSearch,
} from "@/components/ListFilters";
import { t } from "@/lib/i18n";
import { permissionView } from "@production-ready/system-settings/agent-chat";
import { JsonPanel } from "@/pages/shared/page-helpers";

export function ToolsPage() {
  const tools = useQuery({ queryKey: ["tools"], queryFn: agentApi.listTools });
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const list = tools.data?.tools ?? [];
  const [toolQuery, setToolQuery] = useListSearch("tools");
  const visibleTools = list.filter((tool) => matchesSearch(toolQuery, [tool.name, tool.description]));
  const selected = visibleTools.find((tool) => tool.name === selectedName) ?? visibleTools[0];

  const columns: DataTableColumn<ToolDefinition>[] = [
    {
      key: "name",
      header: t("common.tool"),
      sortable: true,
      sortValue: (tool) => tool.name,
      rowHeader: true,
      render: (tool) => (
        <RowTitleButton
          title={tool.name}
          current={tool.name === selected?.name}
          onClick={() => setSelectedName(tool.name)}
        />
      ),
    },
    {
      key: "permission",
      header: t("common.permission"),
      sortable: true,
      sortValue: (tool) => permissionView(tool.permission_level).label,
      render: (tool) => (
        <StatusBadge {...permissionView(tool.permission_level)} icon={false} />
      ),
    },
  ];

  return (
    <>
      <PageHeader title={t("nav.tools")} subtitle={t("page.tools.subtitle")} />
      <PageBody>
        <QueryState query={tools} loadingLabel={t("loading.tools")} skeleton={<TableSkeleton columns={2} />}>
          <AgentSplitPane
            splitId="tools-list"
            left={
              <Section title={t("tool.list")}>
                <ListToolbar
                  search={
                    <ListSearchField
                      id="tool-search"
                      label={t("tool.search")}
                      value={toolQuery}
                      onSearch={setToolQuery}
                    />
                  }
                  count={listCount(list.length, visibleTools.length, Boolean(toolQuery.trim()))}
                  testId="tool-list-toolbar"
                />
                <PagedDataTable
                  pageKey="tools"
                  defaultSort={{ key: "name", direction: "asc" }}
                  resetKey={toolQuery}
                  rows={visibleTools}
                  columns={columns}
                  getRowKey={(tool) => tool.name}
                  selectedRowKey={selected?.name ?? null}
                  onRowClick={(tool) => setSelectedName(tool.name)}
                  ariaLabel={t("tool.list")}
                  empty={
                    list.length ? (
                      <NoMatchState title={t("tool.noMatch")} onClear={() => setToolQuery("")} />
                    ) : (
                      <EmptyState title={t("common.empty.title")} />
                    )
                  }
                />
              </Section>
            }
            right={
              selected ? (
                <ToolCard tool={selected} />
              ) : (
                // 詳細の箱（ToolCard）と同じ場所に出るので、同じ白い箱に入れる（#6248）。
                <Card className="min-w-0">
                  <CardContent>
                    <EmptyState title={t("common.empty.title")} hint={t("tool.selectHint")} />
                  </CardContent>
                </Card>
              )
            }
          />
        </QueryState>
      </PageBody>
    </>
  );
}

function ToolCard({ tool }: { tool: ToolDefinition }) {
  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row items-start justify-between gap-block">
        <div className="min-w-0 space-y-text">
          <CardTitle>{tool.name}</CardTitle>
          {tool.title ? <CardDescription>{tool.title}</CardDescription> : null}
        </div>
        <StatusBadge {...permissionView(tool.permission_level)} icon={false} />
      </CardHeader>
      <CardContent>
        {/* モデルに渡す説明の全文（#7681）。カードの見出し（h2）の下なので最上位の見出しは h3。 */}
        <MarkdownText text={tool.description} headingLevel={3} testId="tool-description" />
        <div className="flex flex-wrap gap-action">
          {tool.audit_tags.map((tag) => (
            <span key={tag} className="min-w-0 max-w-full rounded-md border border-border px-action py-text text-xs text-fg-muted [overflow-wrap:anywhere]">
              {tag}
            </span>
          ))}
        </div>
        <div className="grid min-w-0 gap-block md:grid-cols-2">
          <JsonPanel title={t("settings.mcpDiscovery.inputSchema")} value={tool.input_schema} />
          <JsonPanel title={t("tool.outputSchema")} value={tool.output_schema} />
        </div>
      </CardContent>
    </Card>
  );
}
