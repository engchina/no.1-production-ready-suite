"use client";

import { FileDropzone } from "@production-ready/system-settings";
import { Card, CardContent, MessageText } from "@production-ready/ui";

import { t } from "@/lib/i18n";
import { formatByteSize } from "@/lib/upload-requests";
import {
  ACCEPTED_UPLOAD_EXTENSION_LABELS,
  ACCEPTED_UPLOAD_TYPES,
  hasDefaultUploadTypes,
} from "@/lib/upload-selection";

function uploadFormatsHint(allowedContentTypes: readonly string[] | undefined, restricted: boolean) {
  const formats = ACCEPTED_UPLOAD_EXTENSION_LABELS.join(", ");
  if (allowedContentTypes === undefined) return t("upload.dropzoneExtensions", { formats });
  if (!restricted) return t("upload.dropzoneFormats", { formats });
  if (allowedContentTypes.length === 0) return t("upload.dropzoneNoContentTypes");
  return t("upload.dropzoneContentTypes", { formats: allowedContentTypes.join(", ") });
}

/** 文書のファイルを選ぶ欄（文書のアップロードと個人用の資料）。形式と上限の理由は、選んだ一覧がファイルごとに出す。 */
export function Dropzone({
  onFiles,
  disabled,
  limits,
  allowedContentTypes,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  /** 1 ファイルと合計の上限・一度に送るファイル数の上限（upload-policy）。取得できない間は数を案内しない。 */
  limits?: { max_bytes: number; max_files: number };
  allowedContentTypes?: readonly string[];
}) {
  const restricted = allowedContentTypes !== undefined && !hasDefaultUploadTypes(allowedContentTypes);
  const accept = restricted && !allowedContentTypes.includes("application/octet-stream")
    ? allowedContentTypes.join(",")
    : ACCEPTED_UPLOAD_TYPES;

  return (
    <Card>
      <CardContent className="pt-5">
        <FileDropzone
          label={t("upload.file")}
          hint={
            limits
              ? t("upload.dropzoneHint", { count: limits.max_files, size: formatByteSize(limits.max_bytes) })
              : t("upload.dropzoneMultiple")
          }
          accept={accept}
          acceptAll
          multiple
          formatLabel={uploadFormatsHint(allowedContentTypes, restricted)}
          details={
            allowedContentTypes && !restricted ? (
              <span className="text-xs font-normal text-fg-muted" data-testid="upload-dropzone-unsupported">
                <MessageText text={t("upload.dropzoneUnsupported")} />
              </span>
            ) : undefined
          }
          disabled={disabled}
          dataTestId="upload-file"
          onFiles={onFiles}
        />
      </CardContent>
    </Card>
  );
}
