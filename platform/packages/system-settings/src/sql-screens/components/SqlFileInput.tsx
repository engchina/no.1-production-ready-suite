import {
  useEffect,
  useRef,
  useState,
} from "react";
import {
  useValuesChanged,
} from "../lib/render-sync";
import {
  FileDropzone,
} from "../../index";
import {
  t,
} from "../lib/i18n";


/** UTF-8 で読めない場合は Shift_JIS を試すテキスト読込(SQL/CSV ファイル用)。 */
export async function readTextFileSmart(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  if (!utf8.includes("�")) return utf8;
  try {
    return new TextDecoder("shift_jis").decode(buffer);
  } catch {
    return utf8;
  }
}


/** .sql/.txt ファイルを読み込んで textarea へ流し込むボタン。 */
/** SQL ファイルの読込上限。textarea へそのまま流し込むため、巨大ファイルは受け付けない。 */
export const MAX_SQL_FILE_BYTES = 2 * 1024 * 1024;


export function SqlFileInput({
  onLoad,
  resetSignal = 0,
  disabled = false,
}: {
  onLoad: (text: string) => void;
  resetSignal?: number;
  disabled?: boolean;
}) {
  const [filename, setFilename] = useState("");
  const readSequence = useRef(0);
  useEffect(() => {
    return () => { readSequence.current += 1; };
  }, []);
  useEffect(() => { if (disabled) readSequence.current += 1; }, [disabled]);
  const [errorText, setErrorText] = useState("");

  // reset のレンダーで表示を消し（effect で setState しない）、読み込み中の結果は effect で捨てる。
  const resetRequested = useValuesChanged([resetSignal]);
  if (resetRequested) {
    setFilename("");
    setErrorText("");
  }
  useEffect(() => {
    readSequence.current += 1;
  }, [resetSignal]);

  return (
    <FileDropzone
      label={t("dbAdmin.runner.filePick")}
      accept=".sql,.txt"
      selectedText={filename}
      formatLabel=".sql / .txt"
      maxBytes={MAX_SQL_FILE_BYTES}
      icon="upload"
      disabled={disabled}
      dataTestId="sql-file-input"
      activeText={t("dbAdmin.runner.fileDropActive")}
      errorText={errorText}
      onReject={(reason) => {
        readSequence.current += 1;
        setErrorText(
          reason === "multiple-files"
            ? t("dbAdmin.runner.fileErrorMultiple")
            : t("dbAdmin.runner.fileErrorUnsupported")
        );
      }}
      onFiles={async ([file]) => {
        const sequence = ++readSequence.current;
        setErrorText("");
        if (file.size > MAX_SQL_FILE_BYTES) {
          setErrorText(
            t("dbAdmin.runner.fileErrorTooLarge", { size: MAX_SQL_FILE_BYTES / (1024 * 1024) })
          );
          return;
        }
        try {
          const text = await readTextFileSmart(file);
          if (sequence !== readSequence.current) return;
          onLoad(text);
          setFilename(file.name);
        } catch {
          if (sequence !== readSequence.current) return;
          setErrorText(t("dbAdmin.runner.fileErrorRead"));
        }
      }}
    />
  );
}
