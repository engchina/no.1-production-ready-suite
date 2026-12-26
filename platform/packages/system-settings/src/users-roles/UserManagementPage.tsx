import {
  MessageText,
  apiErrorMessage,
  compareNames,
  Banner,
  CombinedBanner,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CopyButton,
  EmptyState,
  FilterChipGroup,
  DataLoadFailureState,
  displayDateTimeFormat,
  ErrorState,
  FormStatus,
  toast,
  DataTable,
  type DataTableColumn,
  type DataTableSort,
  StatusBadge,
  PageHeader,
  FormGrid,
  ListToolbar,
  listCountText,
  FieldActionRow,
  Fieldset,
  TextField,
  PageBody,
  useConfirm,
  ProcessingIndicator,
  RadioOptionGroup,
  ObjectActionBar,
  RowActionMenu,
  FormActionBar,
  cn,
  type EntityAction,
  SaveErrorBanner,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  RowTitleButton,
} from "@production-ready/ui";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  FileUp,
  KeyRound,
  LockKeyholeOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserRound,
  UserX,
} from "lucide-react";

import { useUnsavedChangesGuard } from "../guards/useUnsavedChangesGuard";
import { fieldActionRowWidthClasses } from "../oci/InputActionField";
import { useRequestScope } from "../oci/useRequestScope";
import { t } from "./messages";
import { compareRoleDisplayNames, roleDisplayName } from "./RoleNameBadges";
import { PasswordIssueBar, canIssuePassword, usePasswordIssue } from "./PasswordIssueBar";
import { UserImportView } from "./UserImportView";
import { userAffiliation, userDisplayName } from "./userDisplayName";
import {
  SECURITY_NEW_ENTITY_ID,
  SecurityDetailField,
  SecurityEditorFallback,
  SecuritySearchField,
  SecurityClearSearchAction,
  SecurityActionErrorBanner,
  SecurityListPagination,
  describeErrorMessageOnly,
  isAbortError,
  mapFieldErrors,
  nextUserRoleIds,
  securityActionError,
  securityListCount,
  type SecurityActionError,
  unmappedErrorMessage,
  useFocusAfterCommit,
  usePagedSelectionList,
  useReturnFocusToRow,
  useSecurityEditorSelection,
  withoutFieldError,
} from "./shared";
import {
  SYSTEM_ADMIN_ROLE_CODE,
  type AssignedRole,
  type DescribeApiError,
  type SecurityRole,
  type SecurityUser,
  type UserManagementApi,
} from "./types";

export interface UserManagementPageProps {
  api: UserManagementApi;
  /** ユーザーの作成・編集・無効化などを行えるか（製品の権限判定）。false なら同じエディタを読み取り専用で出す。 */
  canManage: boolean;
  /** ログイン中のユーザー。自分自身は削除できない。 */
  currentUserUuid?: string | null;
  /** 製品の API エラーから入力項目のエラーとエラーコードを取り出す。 */
  describeError?: DescribeApiError;
}

/** 一覧（null）・新規作成・編集・URL の対象が無い（読み込み中を含む）。 */
type UserView = "list" | "create" | "edit" | "missing" | "import";

/** 対象のユーザーではなく、CSV の取り込みの画面を開く URL の値（`?user=import`。#7233）。 */
const USER_IMPORT_TARGET = "import";
const NON_USER_TARGETS: readonly string[] = [SECURITY_NEW_ENTITY_ID, USER_IMPORT_TARGET];

interface ResetPasswordError {
  userUuid: string;
  message: string;
}

/** 作成・リセットで発行した一時パスワード（そのユーザーのエディタの「サインインの状態」に出す）。 */
interface IssuedPassword {
  userUuid: string;
  password: string;
}

interface UserDraftState {
  loginUserId: string;
  displayName: string;
  selectedRoleId: string;
  temporaryPassword: string;
}

type UserFormField = keyof UserDraftState;
type UserFieldErrors = Partial<Record<UserFormField, string>>;

const USER_POINTER_TO_FIELD = {
  "/login_user_id": "loginUserId",
  "/display_name": "displayName",
  "/role_ids": "selectedRoleId",
  "/temporary_password": "temporaryPassword",
} as const satisfies Readonly<Record<string, UserFormField>>;

const EMPTY_DRAFT: UserDraftState = {
  loginUserId: "",
  displayName: "",
  selectedRoleId: "",
  temporaryPassword: "",
};

function compareText(left: string, right: string, direction: DataTableSort["direction"]) {
  return compareNames(left, right, direction);
}

function assignedRoleLabel(role: AssignedRole) {
  // ロール名で出す。参照できない（削除済みの）ロールは ID（UUID）を出さない（#1682）。
  const name = roleDisplayName(role);
  if (role.deleted || name === roleDisplayName(null)) return name;
  return role.archived ? t("security.users.archivedRoleLabel", { role: name }) : name;
}

function userStatusLabel(user: SecurityUser) {
  return user.status === "ACTIVE" ? t("security.common.active") : t("security.common.disabled");
}

/** 一時パスワードの状態（未発行 / 変更待ち）。自分のパスワードに変えた後は空。 */
function passwordStateLabel(user: SecurityUser) {
  if (user.password_issued === false) return t("security.users.passwordNotIssued");
  return user.force_password_change ? t("security.users.passwordChangePending") : "";
}

/** 一覧を一時パスワードの状態で絞り込む値（#7233）。 */
type PasswordFilter = "all" | "notIssued" | "pending";

const PASSWORD_FILTER_LABELS: Record<PasswordFilter, string> = {
  all: t("security.userImport.kind.all"),
  notIssued: t("security.users.passwordNotIssued"),
  pending: t("security.users.passwordChangePending"),
};

/** 状態の文字（狭い画面の行の補足・検索に使う）。有効 / 無効と、ロック中・パスワード変更待ち。 */
function userStatusSummary(user: SecurityUser) {
  return [
    userStatusLabel(user),
    user.locked_until ? t("security.users.locked") : "",
    passwordStateLabel(user),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * ユーザー管理（3製品共通。NL2SQL の画面を移設。#206）。全幅の一覧 → 全幅のエディタ（A 型。#4635）。
 * 開いている対象は URL の `?user=`（`new` は新規作成）が唯一の情報源。
 */
export function UserManagementPage({
  api,
  canManage,
  currentUserUuid = null,
  describeError = describeErrorMessageOnly,
}: UserManagementPageProps) {
  const confirm = useConfirm();
  const [users, setUsers] = useState<SecurityUser[]>([]);
  const [roles, setRoles] = useState<SecurityRole[]>([]);
  const [loading, setLoading] = useState(true);
  // 「最新情報を取得」を押した読み直しの間だけ、そのボタンを回す。初回の読込・エラーからの再試行は
  // 押していないので、一覧の読込表示がスピナーを出し、「最新情報を取得」は disabled だけにする（#819）。
  const [refreshRequested, setRefreshRequested] = useState(false);
  // 一括発行・取り込みの後の読み直しは、前の行を残す（#4649）。
  const initialLoading = loading && !refreshRequested && users.length === 0 && roles.length === 0;
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  // 対象への操作（有効化・無効化・ロック解除・パスワードのリセット・削除）の失敗。失敗した操作の文を見出しにして、
  // 起点の近く（一覧は表の直上、エディタは操作のあるカードの見出しの直下）に出す（messaging.md §10.1。#6215）。
  // 次の操作を始めるときに消すので、出るのは最後に失敗した操作だけ。
  const [actionError, setActionError] = useState<SecurityActionError | null>(null);
  const [formError, setFormError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<UserFieldErrors>({});
  const selection = useSecurityEditorSelection("user");
  const target = selection.selectedId;
  const [search, setSearch] = useState("");
  const [passwordFilter, setPasswordFilter] = useState<PasswordFilter>("all");
  const [sort, setSort] = useState<DataTableSort>({ key: "user", direction: "asc" });
  const [draft, setDraft] = useState<UserDraftState>(EMPTY_DRAFT);
  const [baseline, setBaseline] = useState<UserDraftState>(EMPTY_DRAFT);
  // 今の draft がどの対象のものか（"new" / user_uuid / null）。URL の対象が変わったら入れ直す。
  const [draftFor, setDraftFor] = useState<string | null>(null);
  // 最後に開いた対象（一覧へ戻ったときに、その行のページとフォーカスを戻す）。
  const [lastOpenedId, setLastOpenedId] = useState<string | null>(null);
  const [unlockingUserId, setUnlockingUserId] = useState<string | null>(null);
  const [copyPasswordError, setCopyPasswordError] = useState("");
  const [resettingUserId, setResettingUserId] = useState<string | null>(null);
  const [statusChangingUserId, setStatusChangingUserId] = useState<string | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [resetPasswordError, setResetPasswordError] = useState<ResetPasswordError | null>(null);
  // 発行した一時パスワードは URL と同期するフォームの値（draft）と分けて持つ。URL の切り替えの途中の描画で
  // draft を入れ直しても消えないようにし、利用者の操作（一覧へ戻る・ほかの対象を開く・新規作成・削除）でだけ消す。
  const [issuedPassword, setIssuedPassword] = useState<IssuedPassword | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const loadSequence = useRef(0);
  const loginUserIdRef = useRef<HTMLInputElement | null>(null);
  const displayNameRef = useRef<HTMLInputElement | null>(null);
  const temporaryPasswordRef = useRef<HTMLInputElement | null>(null);
  const roleGroupRef = useRef<HTMLDivElement | null>(null);
  const { abortAll, run: runScopedRequest } = useRequestScope();

  const creating = target === SECURITY_NEW_ENTITY_ID && canManage;
  const editingUser =
    target && !creating ? (users.find((user) => user.user_uuid === target) ?? null) : null;
  const view: UserView = !target
    ? "list"
    : creating
      ? "create"
      : canManage && target === USER_IMPORT_TARGET
        ? "import"
        : editingUser
          ? "edit"
          : "missing";
  const draftKey = view === "create" ? SECURITY_NEW_ENTITY_ID : view === "edit" ? (editingUser?.user_uuid ?? null) : null;

  const roleById = useMemo(
    () => new Map(roles.map((role) => [role.role_id, role])),
    [roles]
  );
  const systemAdminRoleId = useMemo(
    () => roles.find((role) => role.role_code === SYSTEM_ADMIN_ROLE_CODE)?.role_id ?? null,
    [roles]
  );
  const isSystemAdminRole = (role: SecurityRole) =>
    role.role_code === SYSTEM_ADMIN_ROLE_CODE || role.role_id === systemAdminRoleId;
  // SYSTEM_ADMIN は構成管理者（.env の system_admin）だけが持ち、DB のユーザーには割り当てない。
  // 新規作成・編集のどちらでも選択肢に出さない（#1792）。
  // 選べるロールは名前の順（#2765）。
  const roleOptions = roles.filter((role) => !isSystemAdminRole(role)).sort(compareRoleDisplayNames);
  const systemAdminRoleHidden = roleOptions.length < roles.length;
  const selectKnownRoleId = (roleIds: string[]) => {
    // 選択肢に無い SYSTEM_ADMIN は選ばない（「ほかに割り当てられているロール」に出る）。
    const availableRoleIds = new Set(roleOptions.map((role) => role.role_id));
    return roleIds.find((roleId) => availableRoleIds.has(roleId)) ?? "";
  };

  const draftFromUser = (user: SecurityUser): UserDraftState => ({
    loginUserId: user.login_user_id,
    displayName: user.display_name,
    selectedRoleId: selectKnownRoleId(user.role_ids),
    temporaryPassword: "",
  });

  const resetFormMessages = () => {
    setFormError("");
    setFieldErrors({});
    setCopyPasswordError("");
    setResetPasswordError(null);
  };

  // URL の対象（新規作成・別のユーザー・一覧）が変わったら、フォームをその対象の値で入れ直す（render 中に同期する）。
  if (draftKey !== draftFor) {
    const nextDraft = editingUser && view === "edit" ? draftFromUser(editingUser) : EMPTY_DRAFT;
    setDraftFor(draftKey);
    setDraft(nextDraft);
    setBaseline(nextDraft);
    resetFormMessages();
  }
  if (target && !NON_USER_TARGETS.includes(target) && target !== lastOpenedId) {
    setLastOpenedId(target);
  }

  const issuedTemporaryPassword =
    editingUser && issuedPassword?.userUuid === editingUser.user_uuid ? issuedPassword.password : "";
  // 一時パスワードの欄の操作（コピー・再発行）の失敗。欄の下に出し、欄の aria-describedby で結び付ける。
  const temporaryPasswordActionError =
    copyPasswordError ||
    (resetPasswordError?.userUuid === editingUser?.user_uuid ? (resetPasswordError?.message ?? "") : "");
  // 一時パスワードの欄（md）とコピーの操作の行の幅（#1891）。
  const temporaryPasswordRowWidth = fieldActionRowWidthClasses("md");
  // 管理の権限が無い・無効なユーザーは、同じエディタを読み取り専用で出す。
  const disabledUser = view === "edit" && editingUser?.status !== "ACTIVE";
  const userFormReadOnly = !canManage || disabledUser;
  // 名前と所属は CSV が正本なので、画面では変えない（#7233）。
  const imported = view === "edit" && editingUser?.registration_source === "CSV";
  const canSubmitUserForm = !userFormReadOnly;
  const passwordIssue = usePasswordIssue({ api: api.userImport, users, onIssued: () => void load() });
  const accountActionBusy =
    passwordIssue.progress !== null || resettingUserId !== null || statusChangingUserId !== null || deletingUserId !== null || unlockingUserId !== null;
  const operationBusy = busy || accountActionBusy || loading;
  // 保存を試みた回数（保存の失敗の Banner を、同じ文言の失敗でも入れ直す。#585）。
  const [submitAttempt, setSubmitAttempt] = useState(0);
  const inputReadOnly = userFormReadOnly || operationBusy;
  const isDirty = (view === "create" || view === "edit") && (
    draft.loginUserId !== baseline.loginUserId || draft.displayName !== baseline.displayName ||
    draft.selectedRoleId !== baseline.selectedRoleId ||
    (view === "create" && draft.temporaryPassword !== baseline.temporaryPassword)
  );
  const confirmLeave = async () => !operationBusy && (!isDirty || await confirm({
    title: t("security.common.discardTitle"),
    description: t("security.common.discardDescription"),
    confirmLabel: t("security.common.discardConfirm"),
    tone: "danger",
    dismissOnOverlay: false,
  }));
  useUnsavedChangesGuard(isDirty || busy || accountActionBusy, confirmLeave);
  // 破棄して一覧へ戻るとき、離脱ガードが外れた（未保存でなくなった）commit の後で履歴を戻す
  // （先に戻ると、ブラウザの戻ると同じ確認がもう一度出る）。
  const scheduleLeave = useFocusAfterCommit(!isDirty);

  const assignedRoles = useCallback((user: SecurityUser): AssignedRole[] => {
    if (user.assigned_roles?.length) return user.assigned_roles;
    return user.role_ids.map((id) => {
      const role = roleById.get(id);
      return role
        ? {
            role_id: role.role_id,
            role_code: role.role_code,
            display_name: role.display_name,
            is_built_in: role.is_built_in,
            archived: role.archived,
          }
        : {
            // 一覧に無いロール。ID を名前の欄に入れない（#1682）。
            role_id: id,
            role_code: "",
            display_name: "",
            is_built_in: false,
            archived: true,
            deleted: true,
          };
    });
  }, [roleById]);
  // 一覧の検索・並べ替え（useMemo）から使うため、roleById が変わったときだけ作り直す。
  const roleSummary = useCallback((user: SecurityUser) => {
    const names = assignedRoles(user).map(assignedRoleLabel);
    return names.length > 0 ? names.join(", ") : t("security.common.none");
  }, [assignedRoles]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users
      .filter((user) => {
        if (passwordFilter !== "all" && passwordStateLabel(user) !== PASSWORD_FILTER_LABELS[passwordFilter]) return false;
        if (!q) return true;
        return (
          user.display_name.toLowerCase().includes(q) ||
          user.login_user_id.toLowerCase().includes(q) ||
          userAffiliation(user).toLowerCase().includes(q) ||
          userStatusSummary(user).toLowerCase().includes(q) ||
          roleSummary(user).toLowerCase().includes(q)
        );
      })
      .sort((left, right) => {
        if (sort.key === "affiliation") {
          return compareText(userAffiliation(left), userAffiliation(right), sort.direction);
        }
        if (sort.key === "roles") return compareText(roleSummary(left), roleSummary(right), sort.direction);
        if (sort.key === "status") return compareText(userStatusLabel(left), userStatusLabel(right), sort.direction);
        // 1 列目は表示名を出すため、表示名で並べる（#1696）。
        return compareText(userDisplayName(left), userDisplayName(right), sort.direction);
      });
  }, [passwordFilter, roleSummary, search, sort, users]);

  // 一覧は 100 件ずつのページ（表示件数は選べる）。検索語・並べ替えが変わったら 1 ページ目へ戻す（#1891）。
  // エディタから戻ったときは、開いていた行のあるページを出す。
  const userList = usePagedSelectionList({
    items: filteredUsers,
    getKey: (user) => user.user_uuid,
    selectedId: lastOpenedId,
    active: view === "list",
    ready: !loading,
    resetKey: `${search}\u0000${passwordFilter}\u0000${sort.key}\u0000${sort.direction}`,
    pagingKey: "users",
  });
  const userListCount = securityListCount(users.length, filteredUsers.length, passwordFilter === "all" ? search : passwordFilter);
  // 絞り込みを変えたら選択を外す（見えない行に発行しない。RAG の文書一覧と同じ）。
  const changeFilters = (nextSearch: string, nextPassword: PasswordFilter) => {
    setSearch(nextSearch);
    setPasswordFilter(nextPassword);
    passwordIssue.setSelected(new Set());
  };
  const filtered = Boolean(search) || passwordFilter !== "all";
  const clearFilters = () => changeFilters("", "all");
  // まとめて発行できる人がいるときだけ、選択の列と操作の行を出す（#7233）。
  const canIssue = canManage && users.some(canIssuePassword);
  const matchingIds = canIssue ? filteredUsers.filter(canIssuePassword).map((user) => user.user_uuid) : [];
  const pageIds = canIssue ? userList.pageItems.filter(canIssuePassword).map((user) => user.user_uuid) : [];
  const pageSelected = pageIds.length > 0 && pageIds.every((id) => passwordIssue.selected.has(id));
  const toggleSelected = (ids: readonly string[], on: boolean) => {
    const next = new Set(passwordIssue.selected);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    passwordIssue.setSelected(next);
  };
  useReturnFocusToRow(view === "list", lastOpenedId);

  const load = async (announce = false) => {
    if (busy || accountActionBusy) return;
    const sequence = loadSequence.current + 1;
    loadSequence.current = sequence;
    setLoading(true);
    setRefreshRequested(announce);
    setLoadError("");
    setActionError(null);
    await requestData(sequence, announce);
  };

  // 製品が描画のたびに新しい api オブジェクトを渡しても初回読込をやり直さないよう、最新の api は ref で読む。
  const apiRef = useRef(api);
  useLayoutEffect(() => {
    apiRef.current = api;
  });

  // 読込中・エラー表示の初期化は呼び出し側で行う（初回表示は初期 state が読込中）。
  // 初回読込の effect から使うため、安定した参照にする（依存は useRequestScope の安定した run だけ）。
  const requestData = useCallback(async (sequence: number, announce: boolean) => {
    try {
      await runScopedRequest(async (signal) => {
        const [userRows, roleRows] = await Promise.all([
          apiRef.current.users({ signal }),
          apiRef.current.roles(false, { signal }),
        ]);
        if (signal.aborted || sequence !== loadSequence.current) return;
        setUsers(userRows);
        setRoles(roleRows.filter((role) => !role.archived));
      });
      if (announce && sequence === loadSequence.current) {
        toast.success(t("common.action.refreshed"));
      }
    } catch (cause) {
      if (isAbortError(cause)) {
        return;
      }
      const nextError =
        cause instanceof Error && cause.message.trim()
          ? cause.message
          : t("security.common.loadError");
      if (sequence === loadSequence.current) setLoadError(nextError);
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [runScopedRequest]);

  // abortAll / requestData は安定した参照なので、この effect はマウント時に 1 回だけ動く。
  useEffect(() => {
    const sequence = loadSequence.current + 1;
    loadSequence.current = sequence;
    void requestData(sequence, false);
    return () => {
      loadSequence.current += 1;
      abortAll();
    };
  }, [abortAll, requestData]);

  const clearFieldError = (field: UserFormField) => {
    setFieldErrors((current) => withoutFieldError(current, field));
    setFormError("");
  };

  const updateDraftField = <Field extends UserFormField>(
    field: Field,
    value: UserDraftState[Field]
  ) => {
    if (userFormReadOnly) return;
    setDraft((current) => ({ ...current, [field]: value }));
    clearFieldError(field);
  };

  // 送信中は欄が disabled のため、操作できる状態を commit した後に移す（#424）。
  const scheduleFocus = useFocusAfterCommit(!inputReadOnly);
  const focusFirstFieldError = (errors: UserFieldErrors) => {
    scheduleFocus(() => {
      if (errors.loginUserId) loginUserIdRef.current?.focus();
      else if (errors.displayName) displayNameRef.current?.focus();
      else if (errors.temporaryPassword) temporaryPasswordRef.current?.focus();
      else if (errors.selectedRoleId) {
        // 群の中の入力はロールのラジオだけ。
        roleGroupRef.current?.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
      }
    });
  };

  const openUser = async (user: SecurityUser) => {
    if (operationBusy || !(await passwordIssue.confirmDiscard())) return;
    setActionError(null);
    setIssuedPassword(null);
    selection.open(user.user_uuid);
  };

  const openView = async (id: string) => {
    if (!(await passwordIssue.confirmDiscard())) return;
    setActionError(null);
    setIssuedPassword(null);
    selection.open(id);
  };

  /** 一時パスワード（作成・リセットの結果）を持たせて、そのユーザーのエディタを開く。 */
  const showUserWithPassword = (user: SecurityUser, temporaryPassword: string, how: "open" | "replace") => {
    setIssuedPassword({ userUuid: user.user_uuid, password: temporaryPassword });
    setCopyPasswordError("");
    if (how === "open") selection.open(user.user_uuid);
    else selection.replace(user.user_uuid);
  };

  const returnToList = async () => {
    if (!(await confirmLeave())) return;
    setActionError(null);
    setIssuedPassword(null);
    if (isDirty) {
      setDraft(baseline);
      scheduleLeave(selection.close);
      return;
    }
    selection.close();
  };

  // 変更を破棄: 入力を開いたときの値に戻す（#1786。変更が無いときは disabled）。
  const discardChanges = () => {
    setDraft(baseline);
    setFieldErrors({});
    setFormError("");
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (operationBusy || !canSubmitUserForm) return;
    setSubmitAttempt((current) => current + 1);
    setFormError("");
    setFieldErrors({});
    setActionError(null);
    // 未入力は送信前に欄の下へ出し、最初のエラーの欄へフォーカスする（noValidate。#531）。
    const requiredErrors: UserFieldErrors = {};
    if (view === "create" && !draft.loginUserId.trim()) {
      requiredErrors.loginUserId = t("security.users.loginUserIdRequired");
    }
    if (!draft.displayName.trim()) {
      requiredErrors.displayName = t("security.users.displayNameRequired");
    }
    if (!draft.selectedRoleId) {
      requiredErrors.selectedRoleId = t("security.users.roleRequired");
    }
    if (Object.keys(requiredErrors).length > 0) {
      setFieldErrors(requiredErrors);
      focusFirstFieldError(requiredErrors);
      return;
    }
    const submittedRoleId = draft.selectedRoleId;
    setBusy(true);
    try {
      if (view === "edit") {
        if (!editingUser) return;
        // 選び直したロールだけを置き換え、選択欄に出ないほかのロールは残す（#1050）。
        const updated = await api.updateUser({
          ...editingUser,
          display_name: draft.displayName,
          role_ids: nextUserRoleIds(editingUser.role_ids, baseline.selectedRoleId, submittedRoleId),
        });
        setUsers((rows) => rows.map((row) => (row.user_uuid === updated.user_uuid ? updated : row)));
        // 応答のロールの並びは選んだ順と限らないため、保存したロールが残っていればそれを選択のままにする。
        const savedRoleId = updated.role_ids.includes(submittedRoleId)
          ? submittedRoleId
          : selectKnownRoleId(updated.role_ids);
        setBaseline((current) => ({
          ...current,
          displayName: updated.display_name,
          selectedRoleId: savedRoleId,
        }));
        setDraft((current) => ({
          ...current,
          displayName: updated.display_name,
          selectedRoleId: savedRoleId,
        }));
        toast.success(t("security.common.saved"));
      } else {
        const created = await api.createUser({
          login_user_id: draft.loginUserId,
          display_name: draft.displayName,
          role_ids: [submittedRoleId],
          temporary_password: draft.temporaryPassword || undefined,
        });
        setUsers((rows) => [...rows, created.user]);
        // 作ったユーザーのエディタへ置き換え、発行した一時パスワードを「サインインの状態」に出す。
        showUserWithPassword(created.user, created.temporary_password, "replace");
        toast.success(t("security.common.saved"));
      }
    } catch (cause) {
      const details = describeError(cause);
      const nextErrors = mapFieldErrors(
        details,
        USER_POINTER_TO_FIELD,
        (problem, problemDetails) =>
          problemDetails.code === "SECURITY_USER_LOGIN_ID_CONFLICT" &&
          problem.pointer === "/login_user_id"
            ? t("security.users.loginUserIdConflict")
            : problem.message
      );
      setFieldErrors(nextErrors);
      setFormError(
        unmappedErrorMessage(cause, details, USER_POINTER_TO_FIELD, t("security.common.saveError"))
      );
      if (Object.keys(nextErrors).length > 0) {
        focusFirstFieldError(nextErrors);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleStatus = async (user: SecurityUser) => {
    if (operationBusy) return;
    const enabling = user.status !== "ACTIVE";
    if (
      !enabling &&
      !(await confirm({
        title: t("security.users.disable"),
        description: t("security.users.disableConfirm"),
        tone: "danger",
      }))
    ) {
      return;
    }
    setActionError(null);
    setResetPasswordError(null);
    setStatusChangingUserId(user.user_uuid);
    try {
      const updated = await api.setUserEnabled(user, enabling);
      setUsers((rows) => rows.map((row) => (row.user_uuid === updated.user_uuid ? updated : row)));
      toast.success(
        t(enabling ? "security.users.enableSuccess" : "security.users.disableSuccess")
      );
    } catch (cause) {
      setActionError(
        securityActionError(
          cause,
          t(enabling ? "security.users.enableError" : "security.users.disableError"),
          t("security.common.actionErrorHint"),
        ),
      );
    } finally {
      setStatusChangingUserId(null);
    }
  };

  const handleResetPassword = async (user: SecurityUser) => {
    if (user.status !== "ACTIVE" || operationBusy) return;
    if (
      !(await confirm({
        title: t("security.users.resetPassword"),
        description: t("security.users.resetConfirm"),
        tone: "warning",
      }))
    ) {
      return;
    }
    setActionError(null);
    setCopyPasswordError("");
    setResetPasswordError(null);
    setResettingUserId(user.user_uuid);
    try {
      const result = await api.resetPassword(user.user_uuid);
      setUsers((rows) => rows.map((row) => (row.user_uuid === result.user.user_uuid ? result.user : row)));
      if (view === "edit" && editingUser?.user_uuid === result.user.user_uuid) {
        setIssuedPassword({ userUuid: result.user.user_uuid, password: result.temporary_password });
      } else {
        // 一覧の行からリセットしたときは、そのユーザーのエディタを開いて一時パスワードを出す。
        showUserWithPassword(result.user, result.temporary_password, "open");
      }
      toast.success(t("security.users.oneTimePassword.resetSuccess"));
    } catch (cause) {
      setResetPasswordError({
        userUuid: user.user_uuid,
        message: apiErrorMessage(cause, t("security.users.oneTimePassword.resetError")),
      });
      // 一覧の行からの失敗は一覧の表の直上に出す（エディタでは「サインインの状態」の欄の下）。
      if (view === "list") {
        setActionError(
          securityActionError(cause, t("security.users.resetPasswordError"), t("security.common.actionErrorHint")),
        );
      }
    } finally {
      setResettingUserId(null);
    }
  };

  const handleUnlock = async (user: SecurityUser) => {
    if (operationBusy) return;
    setUnlockingUserId(user.user_uuid);
    setActionError(null);
    try {
      const updated = await api.unlockUser(user.user_uuid);
      setUsers((rows) => rows.map((row) => (row.user_uuid === updated.user_uuid ? updated : row)));
      toast.success(t("security.common.saved"));
    } catch (cause) {
      setActionError(
        securityActionError(cause, t("security.users.unlockError"), t("security.common.actionErrorHint")),
      );
    } finally {
      setUnlockingUserId(null);
    }
  };

  const canDeleteUser = (user: SecurityUser) =>
    user.status === "DISABLED" &&
    !user.is_bootstrap_admin &&
    currentUserUuid !== user.user_uuid;

  const handleDelete = async (user: SecurityUser) => {
    if (operationBusy || !canDeleteUser(user)) return;
    if (
      !(await confirm({
        title: t("security.users.delete"),
        description: t("security.users.deleteConfirm", { name: userDisplayName(user) }),
        confirmLabel: t("common.delete"),
        tone: "danger",
        dismissOnOverlay: false,
      }))
    ) {
      return;
    }

    setActionError(null);
    setResetPasswordError(null);
    setDeletingUserId(user.user_uuid);
    try {
      await api.deleteUser(user);
      setUsers((rows) => rows.filter((row) => row.user_uuid !== user.user_uuid));
      // 削除した対象のエディタは閉じて一覧へ戻す（ほかの対象へ置き換えない）。
      if (target === user.user_uuid) selection.replace(null);
      setLastOpenedId(null);
      setIssuedPassword(null);
      toast.success(t("security.users.deleteSuccess", { name: userDisplayName(user) }));
    } catch (cause) {
      setActionError(
        securityActionError(cause, t("security.users.deleteError"), t("security.users.deleteErrorHint")),
      );
    } finally {
      setDeletingUserId(null);
    }
  };

  /** 対象への操作（行のメニューとエディタの ObjectActionBar で同じ定義。page-archetypes.md §0-6）。 */
  const accountActions = (user: SecurityUser): EntityAction[] =>
    canManage
      ? [
          {
            id: "reset-password",
            label: t("security.users.resetPassword"),
            icon: KeyRound,
            onSelect: () => handleResetPassword(user),
            visible: user.status === "ACTIVE" && !user.is_bootstrap_admin,
            loading: resettingUserId === user.user_uuid,
            // 押したボタンは loading（aria-disabled）でフォーカスを保つ。ネイティブの disabled にしない（#355 / #835）。
            disabled: operationBusy && !(resettingUserId === user.user_uuid),
          },
          {
            id: "unlock",
            label: t("security.users.unlock"),
            icon: LockKeyholeOpen,
            visible: Boolean(user.locked_until),
            loading: unlockingUserId === user.user_uuid,
            disabled: operationBusy && !(unlockingUserId === user.user_uuid),
            onSelect: () => handleUnlock(user),
          },
          {
            id: user.status === "ACTIVE" ? "disable" : "enable",
            label: user.status === "ACTIVE" ? t("security.users.disable") : t("security.users.enable"),
            icon: user.status === "ACTIVE" ? UserX : UserCheck,
            tone: user.status === "ACTIVE" ? "danger" : "default",
            loading: statusChangingUserId === user.user_uuid,
            disabled: operationBusy && !(statusChangingUserId === user.user_uuid),
            onSelect: () => handleToggleStatus(user),
          },
          {
            id: "delete",
            label: t("security.users.delete"),
            icon: Trash2,
            tone: "danger",
            visible: canDeleteUser(user),
            loading: deletingUserId === user.user_uuid,
            disabled: operationBusy && !(deletingUserId === user.user_uuid),
            onSelect: () => handleDelete(user),
          },
        ]
      : [];

  const selectRole = (roleId: string) => {
    if (userFormReadOnly) return;
    updateDraftField("selectedRoleId", roleId);
  };

  // 全幅の表（#4635）。md 未満は先頭の列と行の操作だけを残し、割り当てロールと状態は名前の下の補足 1 行に畳む（横にスクロールさせない。#6297）。
  const userColumns: Array<DataTableColumn<SecurityUser>> = [
    ...(canIssue
      ? [
          {
            key: "select",
            header: (
              <input
                type="checkbox"
                checked={pageSelected}
                disabled={operationBusy || pageIds.length === 0}
                aria-label={t("security.passwordIssue.selectPage")}
                className="cursor-pointer accent-accent-emphasis disabled:cursor-not-allowed"
                onChange={() => toggleSelected(pageIds, !pageSelected)}
              />
            ),
            headerClassName: "w-10",
            className: "align-top",
            render: (user: SecurityUser) => (
              <input
                type="checkbox"
                checked={passwordIssue.selected.has(user.user_uuid)}
                disabled={operationBusy || !canIssuePassword(user)}
                aria-label={t("security.passwordIssue.selectRow", { name: userDisplayName(user) })}
                className="cursor-pointer accent-accent-emphasis disabled:cursor-not-allowed"
                onChange={(event) => toggleSelected([user.user_uuid], event.target.checked)}
              />
            ),
          } satisfies DataTableColumn<SecurityUser>,
        ]
      : []),
    {
      key: "user",
      header: t("security.users.column.user"),
      sortable: true,
      rowHeader: true,
      className: "align-top",
      render: (user) => (
        <RowTitleButton
          title={userDisplayName(user)}
          subtitle={
            <>
              {/* ログイン ID は ID の書体で 2 行目に出す（一覧で見分ける。#4635）。 */}
              <code className="block break-all font-mono">{user.login_user_id}</code>
            </>
          }
          href={selection.hrefFor(user.user_uuid)}
          data-security-row-id={user.user_uuid}
          aria-label={t("security.users.showUser", { name: userDisplayName(user) })}
          onClick={(event) => {
            event.stopPropagation();
            openUser(user);
          }}
        />
      ),
    },
    // 所属は CSV で登録したユーザーだけが持つ。だれも持たなければ列を出さない（#7233）。
    ...(users.some(userAffiliation)
      ? [
          {
            key: "affiliation",
            header: t("security.users.column.affiliation"),
            sortable: true,
            narrow: "summary",
            className: "align-top",
            render: (user: SecurityUser) => <span className="break-words text-sm">{userAffiliation(user)}</span>,
            renderSummary: (user: SecurityUser) => userAffiliation(user),
          } satisfies DataTableColumn<SecurityUser>,
        ]
      : []),
    {
      key: "roles",
      header: t("security.users.column.roles"),
      sortable: true,
      narrow: "summary",
      className: "align-top",
      render: (user) => <span className="break-words text-sm">{roleSummary(user)}</span>,
      renderSummary: (user) => roleSummary(user),
    },
    {
      key: "status",
      header: t("security.common.status"),
      sortable: true,
      narrow: "summary",
      headerClassName: "w-[16rem]",
      className: "align-top",
      render: (user) => <UserStatusBadges user={user} />,
      renderSummary: (user) => userStatusSummary(user),
    },
    // 行のメニューは実際の操作だけ（開くのは行と名前のリンク。page-archetypes.md §0-7）。管理の権限が無ければ列を出さない。
    ...(canManage
      ? [
          {
            key: "actions",
            header: <span className="sr-only">{t("security.common.actions")}</span>,
            align: "right",
            headerClassName: "w-[3.5rem]",
            className: "align-top",
            render: (user: SecurityUser) => (
              <RowActionMenu
                actions={accountActions(user)}
                // 一括選択中と、発行した一時パスワードをダウンロードする前は止める（buttons.md §5.1）。
                disabled={passwordIssue.targets.length > 0 || passwordIssue.issuedCount > 0}
                ariaLabel={`${t("security.common.actions")}: ${userDisplayName(user)}`}
                testId={`security-users-row-actions-${user.user_uuid}`}
              />
            ),
          } satisfies DataTableColumn<SecurityUser>,
        ]
      : []),
  ];

  const initialLoadFailed = Boolean(loadError) && users.length === 0 && roles.length === 0;
  // 編集中のユーザーの、選択欄で選ばれていないほかのロール（保存しても変わらない。#1050）。
  const otherAssignedRoles =
    view === "edit" && editingUser
      ? assignedRoles(editingUser).filter(
          (role) => role.role_id !== baseline.selectedRoleId && role.role_id !== draft.selectedRoleId,
        )
      : [];
  // ロールの欄の見出しと補足（system_admin を割り当てられない案内は補足として欄に結ぶ）。
  const roleLegend = t("security.users.roles");
  const roleHelper = systemAdminRoleHidden ? (
    <span data-testid="security-users-role-system-admin-note"><MessageText text={t("security.users.systemAdminConfigOnly")} /></span>
  ) : undefined;
  const back = { label: t("security.common.backToList"), onClick: () => void returnToList(), disabled: operationBusy, testId: "security-users-back" };

  const firstLoading = loading && users.length === 0 && roles.length === 0;
  if (view === "missing" || (view === "import" && (firstLoading || initialLoadFailed))) {
    return (
      <>
        <PageHeader wide title={t("nav.securityUsers")} back={back} />
        <PageBody wide className="grid gap-4">
          {initialLoadFailed ? (
            <ErrorState message={loadError} onRetry={() => void load()} />
          ) : (
            <SecurityEditorFallback
              loading={loading}
              loadingLabel={t("security.users.loading")}
              title={t("security.users.notFoundTitle")}
              hint={t("security.users.notFoundHint")}
              onBack={() => selection.close()}
              testId="security-users-detail-not-found"
            />
          )}
        </PageBody>
      </>
    );
  }

  if (view === "import") {
    return (
      <UserImportView
        api={api.userImport}
        roleOptions={roleOptions}
        onBack={selection.close}
        onImported={() => {
          selection.close();
          void load();
        }}
      />
    );
  }

  if (view === "create" || view === "edit") {
    return (
      <>
        <PageHeader
          wide
          title={view === "edit" && editingUser ? userDisplayName(editingUser) : t("security.users.form.create")}
          status={view === "edit" && editingUser ? <UserStatusBadges user={editingUser} /> : undefined}
          // 一覧へ戻るは左上（#618）。確定（作成・保存）はフォームの末尾の FormActionBar（#1786）。
          back={back}
        />
        <PageBody wide className="grid grid-cols-1 gap-5">
          <CombinedBanner
            items={[
              !initialLoadFailed && { id: "load", severity: "danger", children: loadError },
              canManage && disabledUser ? { id: "disabled", severity: "info", children: t("security.users.disabledReadonly") } : null,
              editingUser &&
                assignedRoles(editingUser).some((role) => role.archived) && {
                  id: "archived-role",
                  severity: "warning",
                  children: t("security.users.archivedRoleNotice"),
                },
            ]}
          />
          <Card data-testid="security-users-editor">
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
              <CardTitle id="security-users-form-heading" className="flex items-center gap-2">
                <UserRound size={20} aria-hidden="true" />
                {t("security.users.section.basic")}
              </CardTitle>
              {view === "edit" && editingUser && canManage ? (
                // 対象への操作は最初のカードの見出しの右の 1 か所（#618）。
                <ObjectActionBar
                  actions={accountActions(editingUser)}
                  ariaLabel={t("security.users.editActions")}
                  testId="security-users-object-actions"
                />
              ) : null}
            </CardHeader>
            <CardContent>
              {/* 対象への操作（見出しの右の ObjectActionBar）の失敗は、その見出しの直下に出す（#6215）。 */}
              <SecurityActionErrorBanner error={actionError} testId="security-users-action-error" className="mb-5" />
              <form
                ref={formRef}
                className="grid gap-6"
                onSubmit={handleSubmit}
                aria-labelledby="security-users-form-heading"
                noValidate
              >
                {/* 欄の並びは FormGrid（最大 60rem・置き場所 42rem 以上で 2 列）。幅は値の種類の段（#1891）。 */}
                <FormGrid>
                  <TextField
                    ref={loginUserIdRef}
                    id="security-user-login-user-id"
                    label={t("security.users.loginUserId")}
                    required={view === "create"}
                    maxLength={64}
                    width="md"
                    disabled={view === "edit" || inputReadOnly}
                    error={fieldErrors.loginUserId}
                    autoComplete="off"
                    value={draft.loginUserId}
                    onValueChange={(value) => updateDraftField("loginUserId", value)}
                  />
                  <TextField
                    ref={displayNameRef}
                    id="security-user-display-name"
                    label={t("security.users.displayName")}
                    required={!userFormReadOnly && !imported}
                    helper={imported && !userFormReadOnly ? t("security.users.importedReadonly") : undefined}
                    width="md"
                    disabled={inputReadOnly || imported}
                    error={fieldErrors.displayName}
                    value={draft.displayName}
                    onValueChange={(value) => updateDraftField("displayName", value)}
                  />
                  {imported ? (
                    <>
                      <TextField
                        id="security-user-department"
                        label={t("security.users.department")}
                        width="md"
                        disabled
                        value={editingUser?.department ?? ""}
                      />
                      <TextField
                        id="security-user-group-name"
                        label={t("security.users.groupName")}
                        width="md"
                        disabled
                        value={editingUser?.group_name ?? ""}
                      />
                    </>
                  ) : null}
                  {view === "create" ? (
                    <TextField
                      ref={temporaryPasswordRef}
                      id="security-user-temporary-password"
                      label={t("security.users.tempPassword")}
                      type="password"
                      width="md"
                      disabled={inputReadOnly}
                      error={fieldErrors.temporaryPassword}
                      autoComplete="new-password"
                      value={draft.temporaryPassword}
                      onValueChange={(value) => updateDraftField("temporaryPassword", value)}
                      data-testid="security-user-temporary-password"
                    />
                  ) : null}
                </FormGrid>
                <div className="grid gap-2 border-t border-border pt-5">
                  {loadError && roleOptions.length === 0 ? (
                    // ロールの候補を読み取れないまま「利用可能なロールがありません」と見せず、欄の位置に失敗と再試行を出す（#4817）。
                    <Fieldset
                      id="security-users-role"
                      legend={roleLegend}
                      helper={roleHelper}
                      required={!userFormReadOnly}
                    >
                      <DataLoadFailureState
                        error={new Error(loadError)}
                        fallback={t("security.users.rolesLoadError")}
                        labels={{
                          timeout: t("common.dataLoad.timeout"),
                          unavailable: t("common.dataLoad.unavailable"),
                          unavailableRestricted: t("common.dataLoad.unavailableRestricted"),
                          retry: t("common.retry"),
                          staleTitle: (time) => t("common.dataLoad.staleTitle", { time }),
                          staleOther: t("common.dataLoad.staleOther"),
                        }}
                        onRetry={() => void load()}
                        layout="field"
                        testId="security-users-roles-load-failed"
                      />
                    </Fieldset>
                  ) : roleOptions.length === 0 ? (
                    <Fieldset
                      id="security-users-role"
                      legend={roleLegend}
                      helper={roleHelper}
                      required={!userFormReadOnly}
                      error={fieldErrors.selectedRoleId}
                    >
                      <p className="text-sm text-fg-muted"><MessageText text={t("security.users.noRole")} /></p>
                    </Fieldset>
                  ) : (
                    // 保存のエラーのときは、最初の選べるロールへフォーカスを移す（focusFirstFieldError）。
                    <div ref={roleGroupRef}>
                      <RadioOptionGroup
                        id="security-users-role"
                        legend={roleLegend}
                        helper={roleHelper}
                        required={!userFormReadOnly}
                        error={fieldErrors.selectedRoleId}
                        // ロール名だけを出す（コード・ID は出さない。#1682）
                        options={roleOptions.map((role) => ({ value: role.role_id, label: roleDisplayName(role) }))}
                        value={draft.selectedRoleId || null}
                        onValueChange={selectRole}
                        disabled={inputReadOnly}
                      />
                    </div>
                  )}
                  {otherAssignedRoles.length > 0 ? (
                    <p className="text-sm text-fg-muted" data-testid="security-users-other-roles">
                      {t("security.users.otherRoles", {
                        roles: otherAssignedRoles.map(assignedRoleLabel).join(", "),
                      })}
                    </p>
                  ) : null}
                </div>
                {/* 保存の失敗は確定の行の直上の 1 か所だけ（messaging.md §3.3.1。#585 / #1786）。 */}
                <SaveErrorBanner
                  message={formError}
                  attemptKey={submitAttempt}
                  testId="security-users-save-error"
                />
                {canSubmitUserForm ? (
                  // 確定はフォームの末尾の左（作成・保存 → 変更を破棄）。画面の下端に貼り付けない（#1786 / #2715）。
                  <FormActionBar
                    ariaLabel={t("security.users.formActionsLabel")}
                    testId="security-users-form-actions"
                    primaryActions={[
                      {
                        id: view === "edit" ? "save" : "create",
                        label: view === "edit" ? t("security.common.save") : t("security.common.submitCreate"),
                        icon: view === "edit" ? Save : Plus,
                        type: "submit",
                        loading: busy,
                        // 押したボタンは loading（aria-disabled）でフォーカスを保つ。ネイティブの disabled にしない（#355 / #835）。
                        disabled: operationBusy && !busy,
                        testId: "security-users-submit",
                      },
                    ]}
                    secondaryActions={[
                      {
                        id: "discard",
                        label: t("security.common.discardChanges"),
                        icon: RotateCcw,
                        disabled: !isDirty || operationBusy,
                        testId: "security-users-discard",
                        onClick: discardChanges,
                      },
                    ]}
                  />
                ) : null}
              </form>
            </CardContent>
          </Card>

          {view === "edit" && editingUser ? (
            <Card data-testid="security-users-sign-in">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheck size={20} aria-hidden="true" />
                  {t("security.users.section.signIn")}
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4">
                <dl className="grid gap-3 md:grid-cols-3">
                  <SecurityDetailField label={t("security.common.status")}>
                    {userStatusLabel(editingUser)}
                  </SecurityDetailField>
                  <SecurityDetailField label={t("security.users.lock")}>
                    {editingUser.locked_until ? t("security.users.locked") : t("security.common.none")}
                  </SecurityDetailField>
                  <SecurityDetailField label={t("security.users.forceChange")}>
                    {editingUser.force_password_change ? t("security.common.yes") : t("security.common.no")}
                  </SecurityDetailField>
                  {editingUser.delete_scheduled_at ? (
                    <SecurityDetailField label={t("security.users.deleteScheduledAt")}>
                      {displayDateTimeFormat({ dateStyle: "medium" }).format(new Date(editingUser.delete_scheduled_at))}
                    </SecurityDetailField>
                  ) : null}
                </dl>
                {issuedTemporaryPassword || temporaryPasswordActionError ? (
                  // 発行した一時パスワード（作成・リセットの直後だけ）とコピーの操作の行。
                  // エラーは操作の下端がずれないよう footer に出す（#613 / #631）。
                  <FieldActionRow
                    className={temporaryPasswordRowWidth.row}
                    fit={temporaryPasswordRowWidth.fit}
                    actions={
                      <CopyButton
                        text={issuedTemporaryPassword}
                        label={t("security.users.oneTimePassword.copy")}
                        copiedMessage={t("common.action.copied")}
                        failedMessage={t("security.users.oneTimePassword.copyError")}
                        disabled={userFormReadOnly || !issuedTemporaryPassword}
                        onCopied={() => setCopyPasswordError("")}
                        onCopyError={setCopyPasswordError}
                        testId="security-user-temporary-password-copy"
                      />
                    }
                    footer={
                      <div
                        className={cn("space-y-1.5", temporaryPasswordRowWidth.footer)}
                        id="security-user-temporary-password-action-error"
                        data-testid="security-user-temporary-password-error"
                      >
                        <FormStatus tone="danger" message={temporaryPasswordActionError} />
                      </div>
                    }
                  >
                    <TextField
                      id="security-user-temporary-password"
                      label={t("security.users.oneTimePassword.valueLabel")}
                      width="md"
                      readOnly
                      // 無効なユーザーでは発行済みの一時パスワードを使わせない（コピーも止める）。
                      disabled={userFormReadOnly}
                      aria-describedby={temporaryPasswordActionError ? "security-user-temporary-password-action-error" : undefined}
                      autoComplete="off"
                      value={issuedTemporaryPassword}
                      data-testid="security-user-temporary-password"
                    />
                  </FieldActionRow>
                ) : null}
              </CardContent>
            </Card>
          ) : null}
        </PageBody>
      </>
    );
  }

  return (
    <>
      <PageHeader
        wide
        title={t("nav.securityUsers")}
        actions={[
          ...(canManage && !initialLoadFailed
            ? [
                {
                  id: "create-user",
                  kind: "primary" as const,
                  label: t("security.common.create"),
                  icon: Plus,
                  disabled: operationBusy,
                  onClick: () => openView(SECURITY_NEW_ENTITY_ID),
                },
                {
                  id: "import-users",
                  kind: "secondary" as const,
                  label: t("security.userImport.open"),
                  icon: FileUp,
                  disabled: operationBusy,
                  onClick: () => openView(USER_IMPORT_TARGET),
                },
              ]
            : []),
          {
            id: "refresh",
            kind: "utility",
            label: t("common.action.refresh"),
            icon: RefreshCw,
            // 押したボタンは loading（aria-disabled）でフォーカスを保つ。ネイティブの disabled にしない（#355 / #835）。
            disabled: operationBusy && !(loading && refreshRequested),
            onClick: () => load(true),
            loading: loading && refreshRequested,
          },
        ]}
        actionsLabel={t("security.users.actionsLabel")}
        actionsTestId="security-users-actions"
      />
      <PageBody wide className="grid grid-cols-1 gap-4">
        {/* 読み込み（表示の更新）の失敗はページの状態なので、本文の先頭に出す。 */}
        {loadError && !initialLoadFailed ? <Banner severity="danger">{loadError}</Banner> : null}
        {initialLoadFailed ? (
          <ErrorState message={loadError} onRetry={() => void load()} />
        ) : (
          <section className="grid min-w-0 gap-3" aria-label={t("security.users.list")} data-testid="security-users-list">
            {/* 件数はツールバーの右の ListCount 1 か所（#1891）。件数の読み上げは検索欄の resultCountLabel が行う。 */}
            <ListToolbar
              testId="security-users-toolbar"
              search={
                <SecuritySearchField
                  label={t("security.common.search")}
                  placeholder={t("security.users.searchPlaceholder")}
                  value={search}
                  testId="security-users-search"
                  disabled={operationBusy}
                  resultCountLabel={listCountText(userListCount)}
                  onChange={(next) => changeFilters(next, passwordFilter)}
                />
              }
              filters={
                canIssue || passwordFilter !== "all" ? (
                  <FilterChipGroup
                    label={t("security.passwordIssue.state")}
                    value={passwordFilter}
                    options={(["all", "notIssued", "pending"] as const).map((value) => ({
                      value,
                      label: PASSWORD_FILTER_LABELS[value],
                    }))}
                    disabled={operationBusy}
                    onValueChange={(next) => changeFilters(search, next)}
                  />
                ) : undefined
              }
              activeFilterCount={passwordFilter === "all" ? 0 : 1}
              searchActive={Boolean(search)}
              onClearFilters={clearFilters}
              count={{ ...userListCount, live: false, testId: "security-users-count" }}
            />
            {canIssue || passwordIssue.issuedCount > 0 || passwordIssue.skipped > 0 ? (
              <PasswordIssueBar
                issue={passwordIssue}
                pageIds={pageIds}
                matchingIds={matchingIds}
                canIssue={canIssue}
                disabled={operationBusy}
              />
            ) : null}
            {/* 行のメニューの操作の失敗は、表の直上に出す（ページの先頭へ送らない。messaging.md §10.1。#6215）。 */}
            <SecurityActionErrorBanner error={actionError} testId="security-users-action-error" />
            {/* 再読み込みは前の行を残し、ボタンの loading だけで示す。経過時間と Skeleton は最初の読み込みだけ（#4649）。 */}
            {initialLoading ? (
              <ProcessingIndicator
                active
                label={t("security.users.loading")}
                operationKey="security-users-load"
                placement="panel"
                testId="security-users-loading"
              />
            ) : null}
            <div className="grid gap-2">
              <DataTable
                loading={initialLoading}
                rows={userList.pageItems}
                sort={sort}
                onSortChange={(next) => { if (!operationBusy) setSort(next); }}
                // 行の操作以外の領域のクリックでエディタを開く（page-archetypes.md §0-7）。キーボードは名前のリンク。
                onRowClick={openUser}
                getRowKey={(user) => user.user_uuid}
                isRowSelected={canIssue ? (user) => passwordIssue.selected.has(user.user_uuid) : undefined}
                rowProps={(user) => ({ className: INFORMATION_TABLE_ROW_CLASS, "data-testid": `security-users-row-${user.user_uuid}` })}
                ariaLabel={t("security.users.list")}
                testId="security-users-grid"
                scrollAriaLabel={t("security.common.listScrollLabel", { list: t("security.users.list") })}
                scrollTestId="security-users-scroll-region"
                tableClassName="w-full"
                stickyHeader
                visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
                growToViewport
                empty={<EmptyState title={filtered ? t("security.users.noResultsTitle") : t("security.common.empty")} hint={filtered ? t("security.users.noResultsHint") : undefined} action={search ? <SecurityClearSearchAction onClear={() => changeFilters("", passwordFilter)} /> : undefined} />}
                columns={userColumns}
              />
              <SecurityListPagination
                list={userList}
                ariaLabel={t("security.users.pagination")}
                testId="security-users-pagination"
                disabled={operationBusy}
              />
            </div>
          </section>
        )}
      </PageBody>
    </>
  );
}

/** ユーザーの状態（有効 / 無効、ロック中、パスワード変更待ち）。一覧の状態の列とエディタの見出しで使う。 */
function UserStatusBadges({ user }: { user: SecurityUser }) {
  return (
    <div className="flex flex-wrap gap-1">
      <StatusBadge
        variant={user.status === "ACTIVE" ? "success" : "neutral"}
        label={userStatusLabel(user)}
      />
      {user.locked_until ? <StatusBadge variant="warning" label={t("security.users.locked")} /> : null}
      {passwordStateLabel(user) ? <StatusBadge variant="info" label={passwordStateLabel(user)} /> : null}
    </div>
  );
}
