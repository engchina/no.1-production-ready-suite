import {
  Banner,
  DataTable,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  MessageText,
} from "@production-ready/ui";

import { t } from "./messages";

export interface FileImportIssue {
  /** 行と列（例:「3 行目・質問」「ファイル全体」）。 */
  location: string;
  message: string;
}

/** 取り込むファイルの検証で見つけた誤り・警告（件数の案内と、場所・内容の表。3 製品で同じ。#7500）。 */
export function FileImportIssues({
  fileName,
  issues,
  count = issues.length,
  severity = "danger",
  hint,
}: {
  fileName: string;
  issues: readonly FileImportIssue[];
  /** 全体の件数（`issues` が先頭だけのとき）。 */
  count?: number;
  severity?: "danger" | "warning";
  /** 次にすること。 */
  hint: string;
}) {
  const danger = severity === "danger";
  const label = t(danger ? "common.fileImport.errorsLabel" : "common.fileImport.warningsLabel");
  return (
    <>
      <Banner
        severity={severity}
        title={t(danger ? "common.fileImport.errorsTitle" : "common.fileImport.warningsTitle", { file: fileName, count })}
      >
        <p>
          <MessageText text={hint} />
        </p>
        {issues.length < count ? <p>{t("common.fileImport.truncated", { shown: issues.length, count })}</p> : null}
      </Banner>
      <DataTable<FileImportIssue & { key: string }>
        ariaLabel={label}
        rows={issues.map((issue, index) => ({ ...issue, key: `${index}` }))}
        getRowKey={(issue) => issue.key}
        rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
        stickyHeader
        visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
        scrollAriaLabel={label}
        tableClassName="w-full text-sm"
        columns={[
          {
            key: "location",
            header: t("common.fileImport.location"),
            rowHeader: true,
            className: "font-medium text-fg md:whitespace-nowrap",
            render: (issue) => issue.location,
          },
          {
            key: "message",
            header: t("common.fileImport.message"),
            className: "break-words text-fg",
            render: (issue) => issue.message,
          },
        ]}
      />
    </>
  );
}
