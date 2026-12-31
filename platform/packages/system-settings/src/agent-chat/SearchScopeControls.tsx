import { Button, SelectedSources, Switch } from "@production-ready/ui";
import { X } from "lucide-react";
import { useId } from "react";

import { NO_FILE_SELECTION, type FileSelection } from "./file-selection";
import { t } from "./messages";

/** 「個人用の資料も検索」（#7274。RAG 検索と同じ部品の並び）。 */
export function PersonalDocumentsSwitch({ checked, onChange, disabled }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <div className="flex min-h-9 shrink-0 items-center gap-action" data-testid="chat-personal-documents-switch-control">
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} aria-labelledby={`${id}-label`} data-testid="chat-personal-documents-switch" />
      <label htmlFor={id} id={`${id}-label`} className="cursor-pointer text-sm font-medium text-fg">
        {t("personalDocuments.switch")}
      </label>
    </div>
  );
}

/** 入力欄の上の「選んだファイル」（D-7188）。名前・件数・外す操作と、その中だけを探すことを出す。 */
export function SelectedFiles({ selection, onChange, disabled, onEmpty }: {
  selection: FileSelection;
  onChange: (selection: FileSelection) => void;
  disabled: boolean;
  /** 最後の 1 つを外した後に、フォーカスを移す。 */
  onEmpty: () => void;
}) {
  const { files } = selection;
  if (!files.length) return null;
  return (
    <div className="grid min-w-0 flex-1 gap-text" data-testid="chat-selected-files">
      <SelectedSources
        items={files.map((file) => ({ id: file.id, name: file.name || t("fileScope.unnamed") }))}
        label={t("fileScope.chatLabel")}
        count={t("fileScope.count", { count: files.length })}
        removeLabel={(name) => t("fileReview.remove", { name })}
        disabled={disabled}
        focusAfterLast={onEmpty}
        onRemove={(id) => onChange({ ...selection, files: files.filter((file) => file.id !== id) })}
        action={
          <Button
            variant="ghost"
            size="sm"
            icon={X}
            disabled={disabled}
            onClick={() => {
              onChange(NO_FILE_SELECTION);
              onEmpty();
            }}
          >
            {t("fileScope.clear")}
          </Button>
        }
      />
      <p className="text-xs text-fg-muted">{t("fileScope.chatNote")}</p>
    </div>
  );
}
