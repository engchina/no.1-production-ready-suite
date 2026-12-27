import { Banner, Button, ButtonLink, MessageText } from "@production-ready/ui";
import { BrainCog, FileKey, RefreshCw, Workflow } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "@/components/security/AuthProvider";
import { t } from "@/lib/i18n";
import { canOpenRoute } from "@/lib/route-permissions";
import { APP_ROUTES } from "@/lib/routes";

export type GraphRequirement = "DATABASE_UNAVAILABLE" | "MISSING_PROPERTY_GRAPH_PRIVILEGE" | "MISSING_DML_MAINTENANCE_PRIVILEGE" | "MISSING_CREDENTIAL" | "MISSING_MODEL";

/**
 * Graph の構築に足りないものと直し方。設定画面の「Graph の構築」と、ナレッジベースの「構築」で共通（#7223）。
 * 直す画面への導線は、その画面を開ける利用者にだけ出す（messaging.md §3.4.1・§3.4.2）。
 */
export function GraphRequirementsNotice({ title, reasons, extractionModel, embeddingModel, onRetry, retrying, retryDisabled }: {
  onRetry?: () => void; retrying?: boolean; retryDisabled?: boolean;
  title: string; reasons: GraphRequirement[]; extractionModel: string | null; embeddingModel: string | null;
}) {
  const { hasPermission } = useAuth();
  const onSettings = useLocation().pathname === APP_ROUTES.settingsGraphBuild;
  const credential = reasons.includes("MISSING_CREDENTIAL");
  const model = reasons.includes("MISSING_MODEL");
  const extraction = model && !extractionModel;
  const embedding = model && !embeddingModel;
  const canCredential = canOpenRoute(APP_ROUTES.settingsGraphCredential, hasPermission);
  const canExtraction = canOpenRoute(APP_ROUTES.settingsGraphBuild, hasPermission);
  const canModel = canOpenRoute(APP_ROUTES.settingsModel, hasPermission);
  const causes = [
    reasons.includes("DATABASE_UNAVAILABLE") && t("settings.graph.database"),
    reasons.includes("MISSING_PROPERTY_GRAPH_PRIVILEGE") && t("settings.graph.privilege"),
    reasons.includes("MISSING_DML_MAINTENANCE_PRIVILEGE") && t("settings.graph.maintenancePrivilege"),
    credential && t(canCredential ? "settings.graph.credential" : "settings.graph.credentialAsk"),
    extraction && t(onSettings ? "settings.graph.modelMissing"
      : canExtraction ? "settings.graph.extractionMissing" : "settings.graph.extractionAsk"),
    embedding && t(canModel ? "settings.graph.embeddingMissing" : "settings.graph.embeddingAsk"),
  ].filter((cause): cause is string => !!cause);
  const links = [
    credential && canCredential && { to: APP_ROUTES.settingsGraphCredential, icon: FileKey, label: t("settings.graph.openCredential") },
    extraction && canExtraction && !onSettings && { to: APP_ROUTES.settingsGraphBuild, icon: Workflow, label: t("settings.graph.openBuild") },
    embedding && canModel && { to: APP_ROUTES.settingsModel, icon: BrainCog, label: t("settings.graph.openModel") },
  ].filter((link) => !!link);
  return <Banner severity="warning" title={title} action={links.length || onRetry ? <>
    {links.map(({ to, icon, label }) => <ButtonLink key={to} linkComponent={Link} variant="secondary" size="sm" icon={icon}
      to={to}>{label}</ButtonLink>)}
    {onRetry && <Button type="button" variant="secondary" size="sm" icon={RefreshCw} loading={retrying} disabled={retryDisabled} onClick={onRetry}>{t("common.retry")}</Button>}
  </> : undefined}>
    {causes.length ? causes.map((cause) => <p key={cause}><MessageText text={cause} /></p>) : <p>{t("settings.graph.other")}</p>}
  </Banner>;
}
