import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeySquare } from "lucide-react";
import {
  CodeBlock,
  MessageText,
  ApiErrorState,
  Banner,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CopyButton,
  Disclosure,
  EmptyState,
  Fieldset,
  FormActionBar,
  FormGrid,
  FormStatus,
  ListToolbar,
  OneTimeSecret,
  RadioOptionGroup,
  RadioOptionGroupSkeleton,
  SearchableMultiSelect,
  SelectField,
  TableSkeleton,
  TextField,
  TimedLoadingState,
  apiErrorMessage,
  toast,
  useConfirm,
} from "@production-ready/ui";

import { ApiKeysTable } from "./ApiKeysTable";
import { caCertificateUrl, mcpEndpointRows, mcpRegistrationCaUrl, mcpRegistrationExample } from "./endpoints";
import { apiKeyProductNames, apiKeysTranslator, type ApiKeysMessages } from "./messages";
import {
  API_KEY_MAX_PER_USER,
  API_KEY_NAME_MAX_LENGTH,
  API_KEY_PRODUCT_DISPLAY_ORDER,
  API_KEY_PRODUCTS,
  API_KEYS_QUERY_KEY,
  type ApiKey,
  type ApiKeyCreated,
  type ApiKeyProduct,
  type ApiKeyResourceScopes,
  type ApiKeyScopeOption,
  type McpEndpoint,
  type MyApiKeysApi,
} from "./types";

const EXPIRY_OPTIONS = ["30", "90", "365", "none"] as const;
type ExpiryOption = (typeof EXPIRY_OPTIONS)[number];
const AGENT_SCOPE_MODES = ["all", "selected"] as const;
type AgentScopeMode = (typeof AGENT_SCOPE_MODES)[number];
// 製品の選択肢のチップ（checkbox をラベルで包む）。
export const CHOICE_CLASS =
  "flex cursor-pointer items-center gap-action rounded-md border border-border-control bg-surface px-frame py-action text-sm text-fg has-[:checked]:border-accent-emphasis has-[:checked]:bg-accent-subtle";

export interface MyApiKeysPanelProps {
  api: MyApiKeysApi;
  /** 今開いている画面から見た MCP の接続先（`mcpEndpoints` で作る）。公開の URL は一覧の応答から足す（#1870）。 */
  endpoints: McpEndpoint[];
  messages?: ApiKeysMessages;
  /**
   * キーで使える業務 Agent を選ばせる候補（#1874。Agent の画面で発行するときに Agent が渡す）。
   * 渡さない製品（RAG / NL2SQL）では、Agent のキーは利用者が使えるすべての業務 Agent になる。
   */
  agentScopeOptions?: ApiKeyScopeOption[];
  /**
   * `agentScopeOptions` を読み込んでいる間（#4649）。欄の形の Skeleton で場所を確保し、読み込み後に
   * 「使える業務 Agent」の欄が現れて下を押し下げない（経過時間は足さない）。
   */
  agentScopeLoading?: boolean;
  /**
   * `agentScopeOptions` を読み取れなかったときの表示（#4817）。製品が共有の `DataLoadFailureState` の
   * `layout="field"`（欄ごとの文と再試行）を渡す。欄を黙って消さず、欄の位置に出す。
   */
  agentScopeFailure?: ReactNode;
}

/**
 * 自分の API キー（アカウントの画面の「API キー」のタブ。3 製品共通。#1805・#1873・#1874）。
 * 見出し（`PageHeader`）と余白（`PageBody`）はアカウントの画面が持ち、ここは中身のカードだけを描く。
 *
 * - ログインしている利用者は誰でも、自分のキーを発行・一覧・削除できる（メニュー権限を要しない）。
 * - キーは発行した利用者として動き、利用者の現在のロールで権限とデータの範囲を判定する。
 * - 秘密は発行の直後に 1 回だけ、起点の「発行」の直下に全幅で出す（messaging.md §10.1）。
 * - Agent を選んだキーは、使える業務 Agent を「すべて」か「選んだものだけ」にできる（#1874。最小権限）。
 */
export function MyApiKeysPanel({
  api,
  endpoints,
  messages,
  agentScopeOptions,
  agentScopeLoading = false,
  agentScopeFailure,
}: MyApiKeysPanelProps) {
  const t = apiKeysTranslator(messages);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const keys = useQuery({ queryKey: API_KEYS_QUERY_KEY, queryFn: api.list });
  const allKeys = keys.data?.keys ?? [];
  const atLimit = allKeys.length >= API_KEY_MAX_PER_USER;

  const [name, setName] = useState("");
  // 「使える製品」の既定は、どの製品で開いても使える製品のすべて（#1869）。発行の後も同じ既定へ戻す。
  const [products, setProducts] = useState<ApiKeyProduct[]>(() => [...API_KEY_PRODUCTS]);
  const [expiry, setExpiry] = useState<ExpiryOption>("90");
  const [agentScope, setAgentScope] = useState<AgentScopeMode>("all");
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [created, setCreated] = useState<ApiKeyCreated | null>(null);
  const nameError = submitted && !name.trim() ? t("apiKeys.create.nameRequired") : undefined;
  const productsError = submitted && products.length === 0 ? t("apiKeys.create.productsRequired") : undefined;
  const agentSelected = products.includes("agent");
  const scopingAgents = agentSelected && agentScopeOptions !== undefined && agentScope === "selected";
  const agentScopeError =
    submitted && scopingAgents && agentIds.length === 0 ? t("apiKeys.create.agentScope.required") : undefined;

  const create = useMutation({
    mutationFn: () =>
      api.create({
        name: name.trim(),
        products: API_KEY_PRODUCTS.filter((item) => products.includes(item)),
        expires_in_days: expiry === "none" ? null : (Number(expiry) as 30 | 90 | 365),
        ...(scopingAgents ? { resource_scopes: { agent: agentIds } satisfies ApiKeyResourceScopes } : {}),
      }),
    onSuccess: (result) => {
      setCreated(result);
      setName("");
      setProducts([...API_KEY_PRODUCTS]);
      setAgentScope("all");
      setAgentIds([]);
      setSubmitted(false);
      void queryClient.invalidateQueries({ queryKey: API_KEYS_QUERY_KEY });
    },
  });
  const revoke = useMutation({
    mutationFn: (key: ApiKey) => api.revoke(key.id),
    onSuccess: (_, key) => {
      // 発行直後の案内のキーを削除したら、使えなくなったキーの案内を残さない（#7675）。
      setCreated((current) => (current?.key.id === key.id ? null : current));
      void queryClient.invalidateQueries({ queryKey: API_KEYS_QUERY_KEY });
      toast.success(t("apiKeys.revoked"));
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("apiKeys.operationFailed"))),
  });

  function submit() {
    setSubmitted(true);
    if (!name.trim() || products.length === 0 || (scopingAgents && agentIds.length === 0)) return;
    create.mutate();
  }

  function toggleProduct(item: ApiKeyProduct, checked: boolean) {
    setProducts((current) => (checked ? [...new Set([...current, item])] : current.filter((value) => value !== item)));
  }

  async function confirmRevoke(key: ApiKey) {
    const ok = await confirm({
      title: t("apiKeys.revokeTitle", { name: key.name }),
      description: t("apiKeys.revokeDescription", { products: apiKeyProductNames(key.products, t) }),
      confirmLabel: t("apiKeys.revoke"),
      tone: "danger",
    });
    if (ok) revoke.mutate(key);
  }

  return (
    <>
      <McpEndpointsCard endpoints={endpoints} publicBaseUrl={keys.data?.public_base_url ?? ""} t={t} />

      <Card>
        <CardHeader>
          <CardTitle>{t("apiKeys.create.title")}</CardTitle>
          <CardDescription>{t("apiKeys.create.description", { max: API_KEY_MAX_PER_USER })}</CardDescription>
        </CardHeader>
        <CardContent>
          {atLimit ? (
            <Banner severity="info">{t("apiKeys.create.limit", { max: API_KEY_MAX_PER_USER })}</Banner>
          ) : null}
          {/* 欄は値の種類の幅（名前 md・有効期限 sm。#1891）。 */}
          <FormGrid>
            <TextField
              id="api-key-name"
              label={t("apiKeys.create.name")}
              width="md"
              required
              value={name}
              maxLength={API_KEY_NAME_MAX_LENGTH}
              placeholder={t("apiKeys.create.namePlaceholder")}
              error={nameError}
              onValueChange={setName}
            />
            <SelectField<ExpiryOption>
              id="api-key-expiry"
              label={t("apiKeys.create.expiry")}
              width="sm"
              value={expiry}
              options={EXPIRY_OPTIONS.map((option) => ({ value: option, label: t(`apiKeys.create.expiry.${option}`) }))}
              onValueChange={setExpiry}
            />
          </FormGrid>
          <Fieldset legend={t("apiKeys.create.products")} required error={productsError}>
            <div className="flex flex-wrap gap-action">
              {API_KEY_PRODUCT_DISPLAY_ORDER.map((item) => (
                <label key={item} data-surface-tint="accent" className={CHOICE_CLASS}>
                  {/* 製品の複数選択。選択肢が 3 つだけなので、ネイティブの checkbox をラベルで包む。 */}
                  <input
                    type="checkbox"
                    name="api-key-products"
                    value={item}
                    checked={products.includes(item)}
                    onChange={(event) => toggleProduct(item, event.currentTarget.checked)}
                    className="accent-accent-emphasis"
                    data-testid={`api-key-product-${item}`}
                  />
                  {t(`apiKeys.product.${item}`)}
                </label>
              ))}
            </div>
          </Fieldset>
          {agentSelected && agentScopeLoading ? (
            // 「使える業務 Agent」の欄の形（#4649）。見出しと補足は決まった文なのでそのまま出し、2 つの選択肢を
            // 読み込み後の RadioOptionGroup と同じ並びと高さの Skeleton にする（#5343）。
            <div
              aria-busy="true"
              aria-label={t("apiKeys.create.agentScope.loading")}
              data-skeleton="field"
              data-testid="api-key-agent-scope-loading"
            >
              <RadioOptionGroupSkeleton
                legend={t("apiKeys.create.agentScope")}
                helper={t("apiKeys.create.agentScope.hint")}
                count={2}
              />
            </div>
          ) : agentSelected && agentScopeOptions !== undefined ? (
            <div className="grid gap-block">
              <RadioOptionGroup<AgentScopeMode>
                id="api-key-agent-scope"
                legend={t("apiKeys.create.agentScope")}
                helper={t("apiKeys.create.agentScope.hint")}
                options={AGENT_SCOPE_MODES.map((mode) => ({
                  value: mode,
                  label: t(`apiKeys.create.agentScope.${mode}`),
                  inputData: { "data-testid": `api-key-agent-scope-${mode}` },
                }))}
                value={agentScope}
                onValueChange={setAgentScope}
              />
              {agentScope === "selected" ? (
                agentScopeOptions.length === 0 ? (
                  <Fieldset legend={t("apiKeys.create.agentScope.selected")} required error={agentScopeError}>
                    <p className="text-sm text-fg-muted">{t("apiKeys.create.agentScope.empty")}</p>
                  </Fieldset>
                ) : (
                  // 業務 Agent の数に上限は無いので、検索でき、候補の一覧の高さが決まった複数選択にする（#4636）。
                  <div data-testid="api-key-agent-options">
                    <SearchableMultiSelect
                      id="api-key-agent-ids"
                      label={t("apiKeys.create.agentScope.selected")}
                      required
                      error={agentScopeError}
                      options={agentScopeOptions.map((option) => ({ value: option.id, label: option.name }))}
                      value={agentIds}
                      onValueChange={setAgentIds}
                      width="lg"
                    />
                  </div>
                )
              ) : null}
            </div>
          ) : agentSelected && agentScopeFailure ? (
            // 候補を読み取れなかった。欄を黙って消さず、見出しの下に失敗と再試行を出す（#4817）。
            <Fieldset legend={t("apiKeys.create.agentScope")} helper={t("apiKeys.create.agentScope.hint")}>
              {agentScopeFailure}
            </Fieldset>
          ) : agentSelected ? (
            <p className="text-xs leading-5 text-fg-muted" data-testid="api-key-agent-scope-elsewhere">
              <MessageText text={t("apiKeys.create.agentScope.elsewhere")} />
            </p>
          ) : null}
          <FormActionBar
            ariaLabel={t("apiKeys.create.title")}
            primaryActions={[
              {
                id: "create",
                label: t("apiKeys.create.submit"),
                icon: KeySquare,
                loading: create.isPending,
                disabled: atLimit,
                onClick: submit,
                testId: "api-key-create",
              },
            ]}
            status={
              create.error ? (
                <FormStatus tone="danger" message={apiErrorMessage(create.error, t("apiKeys.operationFailed"))} />
              ) : null
            }
          />
          {created ? (
            <OneTimeSecret
              key={created.token}
              id="api-key-created-token"
              title={t("apiKeys.created.title")}
              description={t("apiKeys.created.description")}
              label={t("apiKeys.created.label")}
              value={created.token}
              copyLabel={t("apiKeys.created.copy")}
              copiedMessage={t("apiKeys.created.copied")}
              copyFailedMessage={t("apiKeys.created.copyFailed")}
              doneLabel={t("apiKeys.created.done")}
              onDone={() => setCreated(null)}
              testId="api-key-created"
              valueTestId="api-key-token"
            />
          ) : null}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>{t("apiKeys.list.mine")}</CardTitle>
        </CardHeader>
        <CardContent>
          {keys.isLoading ? (
            <TimedLoadingState label={t("apiKeys.list.loading")} testId="api-keys-loading">
              <TableSkeleton columns={5} />
            </TimedLoadingState>
          ) : keys.error ? (
            <ApiErrorState
              error={keys.error}
              fallback={t("apiKeys.list.loadFailed")}
              retryLabel={t("apiKeys.retry")}
              onRetry={() => void keys.refetch()}
            />
          ) : allKeys.length === 0 ? (
            <EmptyState title={t("apiKeys.list.empty")} hint={t("apiKeys.list.emptyHint")} />
          ) : (
            <div className="grid min-w-0 gap-action">
              {/* 件数はツールバーの右の 1 か所（「全 N 件」。#1891）。 */}
              <ListToolbar count={{ total: allKeys.length }} testId="my-api-key-list-toolbar" />
              <ApiKeysTable
                keys={allKeys}
                t={t}
                showOwner={false}
                growToViewport
                onRevoke={(key) => void confirmRevoke(key)}
                empty={<EmptyState title={t("apiKeys.list.empty")} hint={t("apiKeys.list.emptyHint")} />}
                pagingKey="myApiKeys"
                paginationAriaLabel={t("apiKeys.list.pagerLabel")}
                paginationTestId="my-api-keys-pagination"
              />
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function McpEndpointsCard({
  endpoints,
  publicBaseUrl,
  t,
}: {
  endpoints: McpEndpoint[];
  publicBaseUrl: string;
  t: ReturnType<typeof apiKeysTranslator>;
}) {
  const rows = mcpEndpointRows(endpoints, publicBaseUrl);
  const example = mcpRegistrationExample(rows);
  const caUrl =
    rows.flatMap((row) => [row.publicUrl, row.localUrl]).map((url) => (url ? caCertificateUrl(url) : null)).find(Boolean) ??
    null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("apiKeys.endpoint.title")}</CardTitle>
        <CardDescription>{t("apiKeys.endpoint.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-block">
          {rows.map((row) => {
            const productLabel = t(`apiKeys.product.${row.product}`);
            // この画面の URL と公開の URL が同じなら 1 行（#1870）。
            const lines: { kind: "local" | "public" | "same"; url: string }[] =
              row.localUrl && row.localUrl === row.publicUrl
                ? [{ kind: "same", url: row.localUrl }]
                : [
                    ...(row.localUrl ? [{ kind: "local" as const, url: row.localUrl }] : []),
                    ...(row.publicUrl ? [{ kind: "public" as const, url: row.publicUrl }] : []),
                  ];
            return (
              <div key={row.product} className="grid min-w-0 gap-action" data-testid={`api-keys-endpoint-${row.product}`}>
                <dt className="text-sm font-medium text-fg">{productLabel}</dt>
                {lines.map((line) => {
                  const kindLabel = t(`apiKeys.endpoint.${line.kind}`);
                  return (
                    <dd key={line.kind} className="grid min-w-0 gap-text">
                      <span className="text-xs text-fg-muted">{kindLabel}</span>
                      <span className="flex min-w-0 flex-wrap items-center gap-action">
                        <code
                          className="min-w-0 break-all rounded-md border border-border bg-surface-sunken px-frame py-action font-mono text-sm text-fg"
                          data-testid={`api-keys-endpoint-${row.product}-${line.kind}`}
                        >
                          {line.url}
                        </code>
                        <CopyButton
                          text={line.url}
                          label={t("apiKeys.endpoint.copy")}
                          aria-label={t("apiKeys.endpoint.copyLabel", { product: productLabel, kind: kindLabel })}
                          copiedMessage={t("apiKeys.endpoint.copied")}
                          failedMessage={t("apiKeys.endpoint.copyFailed")}
                        />
                      </span>
                    </dd>
                  );
                })}
              </div>
            );
          })}
        </dl>
        {caUrl ? (
          <p className="break-words text-xs leading-5 text-fg-muted" data-testid="api-keys-ca-note">
            <MessageText text={t("apiKeys.endpoint.caNote")} /> <code className="break-all font-mono">{caUrl}</code>
          </p>
        ) : null}
        <Disclosure summary={t("apiKeys.endpoint.example")} surface="sunken">
          <div className="grid min-w-0 gap-action">
            <CodeBlock surface="sunken" language="shell" label={t("apiKeys.endpoint.example")} testId="api-keys-example">
              {example}
            </CodeBlock>
            <div className="grid min-w-0 gap-text break-words text-xs leading-5 text-fg-muted" data-testid="api-keys-example-note">
              <p><MessageText text={t("apiKeys.endpoint.exampleNote")} /></p>
              <p><MessageText text={t("apiKeys.endpoint.exampleTimeoutNote")} /></p>
              {mcpRegistrationCaUrl(rows) ? <p data-testid="api-keys-example-ca-note"><MessageText text={t("apiKeys.endpoint.exampleCaNote")} /></p> : null}
              <p><MessageText text={t("apiKeys.endpoint.exampleExportNote")} /></p>
            </div>
          </div>
        </Disclosure>
      </CardContent>
    </Card>
  );
}
