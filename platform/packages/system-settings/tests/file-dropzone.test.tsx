import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  FileDropzone,
  FileImportIssues,
  fileMatchesAccept,
  mergeUniqueFiles,
  validateFileDropzoneSelection,
  type FileDropzoneFile,
  type FileDropzoneProps,
} from "../src";

function file(name: string, type: string, size = 10, lastModified = 1): FileDropzoneFile {
  return { name, type, size, lastModified };
}

function render(props: Partial<FileDropzoneProps> = {}) {
  return renderToStaticMarkup(
    <FileDropzone
      label="取込ファイル"
      accept=".csv,.xlsx"
      formatLabel=".CSV / .XLSX"
      dataTestId="sample-file"
      onFiles={() => undefined}
      {...props}
    />,
  );
}

/** ドロップ領域（`<label data-file-dropzone>`）の開始タグ。 */
function dropzoneTag(html: string) {
  return html.match(/<label[^>]*data-file-dropzone[^>]*>/)?.[0] ?? "";
}

/** 目印（`data-file-dropzone-text`）の付いた文の要素の開始タグと、中の文（次の目印か入力まで。タグは除く）。 */
function textPart(html: string, part: "main" | "action") {
  const match = html.match(
    new RegExp(`(<span[^>]*data-file-dropzone-text="${part}"[^>]*>)(.*?)(?=<span[^>]*data-file-dropzone-text=|<input)`),
  );
  return { tag: match?.[1] ?? "", text: (match?.[2] ?? "").replace(/<[^>]*>/g, "") };
}

describe("ファイルの判定（accept の規則・複数選択・重複の除去）", () => {
  it("拡張子は大文字と小文字を区別せず、MIME の wildcard も受け付ける", () => {
    expect(fileMatchesAccept(file("QUERY.SQL", "text/plain"), ".sql,.txt")).toBe(true);
    expect(fileMatchesAccept(file("payload.bin", "text/csv"), "text/csv")).toBe(true);
    expect(fileMatchesAccept(file("photo.bin", "image/png"), "image/*")).toBe(true);
    expect(fileMatchesAccept(file("cases.csv", "text/csv"), ".xlsx")).toBe(false);
  });

  it("1 件だけの欄は、複数のファイルを一部だけ受け付けずに全体を断る", () => {
    expect(
      validateFileDropzoneSelection([file("one.sql", "text/plain"), file("two.sql", "text/plain")], {
        accept: ".sql",
        multiple: false,
      }),
    ).toEqual({ accepted: false, reason: "multiple-files" });
  });

  it("対象外の形式が 1 件でもあれば、全体を断る", () => {
    expect(
      validateFileDropzoneSelection(
        [file("terms.xlsx", "application/octet-stream"), file("notes.exe", "application/x-msdownload")],
        { accept: ".xlsx,.csv", multiple: true },
      ),
    ).toEqual({ accepted: false, reason: "unsupported-type" });
  });

  it("複数選択は同じファイルを重ねず、順序を保つ", () => {
    const first = file("source.pdf", "application/pdf", 100, 10);
    const duplicate = file("source.pdf", "application/pdf", 100, 10);
    const second = file("notes.md", "text/markdown", 20, 11);
    const result = validateFileDropzoneSelection([first, duplicate, second], { accept: ".pdf,.md", multiple: true });
    expect(result.accepted).toBe(true);
    if (result.accepted) expect(result.files).toEqual([duplicate, second]);
    expect(mergeUniqueFiles([first], [duplicate, second])).toEqual([duplicate, second]);
  });
});

describe("鍵・証明書の 1 行の枠の文の見せ方（compact。#6296）", () => {
  it("主な文と形式の表示を切らずに出し、高さは md を最小にして中身に合わせて伸ばす", () => {
    const html = render({ variant: "compact" });
    const zone = dropzoneTag(html);
    expect(zone).toContain('data-testid="sample-file-dropzone"');
    // 固定の高さにしない（1 行に入らない幅では伸びる）。
    expect(zone).toContain("min-h-[var(--control-height-md)]");
    expect(zone).not.toMatch(/(?:^|[\s"])h-\[var\(--control-height-md\)\]/);

    const main = textPart(html, "main");
    const action = textPart(html, "action");
    expect(main.text).toBe("ドラッグ＆ドロップまたは選択");
    expect(action.text).toBe(".CSV / .XLSX");
    for (const tag of [main.tag, action.tag]) {
      // 「…」で切らない。入らない文は枠の中で折り返す。
      expect(tag).not.toMatch(/\btruncate\b|\bline-clamp-|\bwhitespace-nowrap\b|\boverflow-hidden\b/);
      expect(tag).toContain("pr-message-text");
    }
    // 形式の表示の幅を固定の上限で切らない（置いた場所の幅まで）。
    expect(action.tag).not.toMatch(/\bmax-w-(?!full\b)/);
    // 2 つが 1 行に入らなければ、形式の表示を主な文の下へ回す。
    expect(html).toMatch(/<span class="[^"]*\bflex-wrap\b[^"]*"><span[^>]*data-file-dropzone-text="main"/);
  });

  it("選択済みは渡した文と差し替えの表示を出す", () => {
    const html = render({ variant: "compact", selectedText: "sample-data.csv" });
    expect(textPart(html, "main").text).toBe("sample-data.csv");
    expect(textPart(html, "action").text).toBe("クリックして差し替え");
  });

  it("複数選択は件数と追加の表示を出す", () => {
    const html = render({ variant: "compact", multiple: true, selectedCount: 3 });
    expect(textPart(html, "main").text).toBe("3 件のファイルを選択中");
    expect(textPart(html, "action").text).toBe("クリックして追加");
  });
});

describe("大きい枠（既定。D-7500）", () => {
  it("主な文・形式と上限・列構成と記入ルールを、この順に出す", () => {
    const html = render({
      hint: "何を選ぶかの説明",
      labelAside: <button type="button">テンプレートをダウンロード</button>,
      maxRows: 200,
      maxBytes: 10 * 1024 * 1024,
      guide: "必須は「質問」です。",
    });
    expect(textPart(html, "main").text).toBe("ファイルをドラッグ＆ドロップするか、クリックして選択");
    expect(textPart(html, "action").text).toBe(".CSV / .XLSX・200 行・10MB まで");
    const order = ["テンプレートをダウンロード", "何を選ぶかの説明", "data-file-dropzone=", "列構成と記入ルール", "必須は「質問」です。"];
    const positions = order.map((text) => html.indexOf(text));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // 上限と説明は、入力の説明（aria-describedby）として読み上げる。
    const describedBy = html.match(/<input[^>]*aria-describedby="([^"]*)"/)?.[1]?.split(" ") ?? [];
    expect(describedBy).toHaveLength(2);
    for (const id of describedBy) expect(html).toContain(`id="${id}"`);
  });

  it("上限・説明・テンプレートが無ければ、その部分を出さない", () => {
    const html = render();
    expect(textPart(html, "action").text).toBe(".CSV / .XLSX");
    expect(html).not.toContain("列構成と記入ルール");
    expect(html).not.toContain("<button");
  });

  it("選択中だけ、置き換えの案内とクリアを出す", () => {
    expect(render({ onClear: () => undefined })).not.toContain("<button");
    const html = render({ selectedText: "sample-data.csv", onClear: () => undefined });
    expect(textPart(html, "main").text).toBe(
      "sample-data.csv を選択中。別のファイルをドロップかクリックで置き換えます",
    );
    expect(html).toContain("<button");
    // 選んだファイルの名前と対応形式の補足も、入力の説明として読み上げる。
    const described = (markup: string) =>
      (markup.match(/<input[^>]*aria-describedby="([^"]*)"/)?.[1]?.split(" ") ?? []).map(
        (id) => markup.match(new RegExp(`<span id="${id}"[^>]*>(.*?)</span>`))?.[1] ?? "",
      );
    expect(described(html).join()).toContain("sample-data.csv を選択中。");
    expect(described(render({ details: "動画は対応していません" }))).toContain("動画は対応していません");
  });
});

describe("FileImportIssues", () => {
  it("件数・場所・内容を出し、先頭だけのときは全体の件数を添える", () => {
    const html = renderToStaticMarkup(
      <FileImportIssues
        fileName="sample.xlsx"
        issues={[{ location: "3 行目・質問", message: "質問は必須です。" }]}
        count={5}
        hint="直してください。"
      />,
    );
    for (const text of ["sample.xlsx に 5 件の誤りがあります。", "先頭の 1 件を表示しています（全 5 件）。", "3 行目・質問", "質問は必須です。"]) {
      expect(html).toContain(text);
    }
  });
});
