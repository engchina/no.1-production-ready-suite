import { describe, expect, it } from "vitest";

import { mergeUploadSelection, uploadFileProblem } from "../../src/rag-screens/lib/upload-selection";

function file(name: string, size: number, lastModified = 1): File {
  return new File([new Uint8Array(size)], name, { lastModified });
}

describe("uploadFileProblem", () => {
  it("実際に送る MIME タイプを設定と照合し、空の種類には octet-stream を使う", () => {
    const md = { name: "sample.md", size: 3, type: "" };
    expect(uploadFileProblem(md, 10, ["text/markdown"])).toBe("mimeNotAllowed");
    expect(uploadFileProblem(md, 10, ["application/octet-stream"])).toBeNull();
    expect(uploadFileProblem({ ...md, type: "TEXT/MARKDOWN; charset=utf-8" }, 10, ["text/markdown"])).toBeNull();
    expect(uploadFileProblem(md, 10, [])).toBe("mimeNotAllowed");
    expect(uploadFileProblem({ ...md, name: "sample.bin" }, 10, ["application/octet-stream"])).toBe("unsupported");
  });

  it("形式・空・上限超えの順に送れない理由を返し、送れるなら null", () => {
    expect(uploadFileProblem(file("tool.exe", 5), 10)).toBe("unsupported");
    expect(uploadFileProblem(file("README", 5), 10)).toBe("unsupported");
    expect(uploadFileProblem(file("empty.txt", 0), 10)).toBe("empty");
    expect(uploadFileProblem(file("huge.PDF", 11), 10)).toBe("tooLarge");
    expect(uploadFileProblem(file("規程.md", 10), 10)).toBeNull();
  });

  it("HEIC / HEIF・EPUB は変換を案内する理由で止める", () => {
    // pandoc・pi-heif を入れないため（#3351）。
    expect(uploadFileProblem(file("photo.HEIC", 5), 10)).toBe("heicImage");
    expect(uploadFileProblem(file("photo.heif", 5), 10)).toBe("heicImage");
    expect(uploadFileProblem(file("book.epub", 5), 10)).toBe("epubBook");
  });

  // #4730
  it("主要な形式は送り、それ以外は未対応の理由で止める", () => {
    for (const name of ["a.pdf", "a.DOC", "a.docx", "a.ppt", "a.pptx", "a.xls", "a.xlsx", "a.csv", "a.txt", "a.md", "a.markdown", "a.json", "a.html", "a.htm", "a.jpg", "a.jpeg", "a.png"]) {
      expect(uploadFileProblem(file(name, 5), 10)).toBeNull();
    }
    for (const name of ["a.gif", "a.webp", "a.tif", "a.tiff", "a.rst", "a.org", "a.tsv", "a.jsonl", "a.ndjson", "a.xml", "a.xhtml", "a.eml", "a.msg", "a.docm", "a.pptm", "a.xlsm", "a.dotx", "a.dotm", "a.potx", "a.potm", "a.xltx", "a.xltm", "a.odt", "a.rtf"]) {
      expect(uploadFileProblem(file(name, 5), 10)).toBe("unsupported");
    }
  });

  // #3369
  it("音声・動画は取り込まない形式として案内する理由で止める", () => {
    for (const name of ["voice.mp3", "VOICE.WAV", "record.ogg", "meeting.m4a", "clip.mp4", "clip.mov", "clip.webm"]) {
      expect(uploadFileProblem(file(name, 5), 10)).toBe("audioVideo");
    }
  });
});

describe("mergeUploadSelection", () => {
  it("同じファイル（名前・サイズ・更新日時）は重ねず、選んだ順に足す", () => {
    const a = file("a.txt", 3);
    const b = file("b.txt", 3);
    const merged = mergeUploadSelection([a], [file("a.txt", 3), b, file("a.txt", 3, 2)]);
    expect(merged.map((item) => `${item.name}:${item.lastModified}`)).toEqual([
      "a.txt:1",
      "b.txt:1",
      "a.txt:2",
    ]);
  });
});
