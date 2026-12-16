import { useAuth } from "@/components/security/AuthProvider";
import { CAPABILITY_PERMISSIONS as capability, MENU_PERMISSIONS } from "@/lib/permissions";

/** KB 管理者から各操作への継承は一方向。個別の Graph 権限では KB の対象範囲を広げない。 */
export function useGraphPermissions(id?: string) {
  const { user, hasPermission } = useAuth();
  const manager = hasPermission(capability.knowledgeBasesManage);
  const accessible = !!user && hasPermission(MENU_PERMISSIONS.knowledgeBases) &&
    (!id || manager || user.allowed_knowledge_base_ids === null || user.allowed_knowledge_base_ids.includes(id));
  const allowed = (code: string) => accessible && (manager || hasPermission(code));
  const edit = allowed(capability.graphEdit);
  const display = allowed(capability.graphDisplay);
  const build = allowed(capability.graphBuild);
  const publish = allowed(capability.graphPublish);
  const suggest = allowed(capability.graphSuggest);
  const preview = allowed(capability.graphPreview);
  return {
    edit, display, build, publish, suggest, preview,
    any: edit || display || build || publish || suggest || preview,
    governance: edit || publish, history: build || publish,
  };
}
