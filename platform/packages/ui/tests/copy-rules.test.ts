import { describe, expect, it } from "vitest";

import {
  PLACEMENT_WORDS,
  copyEntriesFrom,
  findMissingScriptSpaces,
  findPlacementWordViolations,
  isExplanationKey,
} from "../src/lib/copy-rules";

// 文言の書き方の規則の判定（#6308）。正本は messaging.md §4・§4.4「配置の語の判定」。
describe("文言の書き方の規則の判定", () => {
  it("画面の配置に頼る語を拾う", () => {
    for (const text of [
      "右のボタンで読み取ります。",
      "下の欄に入力します。",
      "画面の右側で確かめます。",
      "右上のボタン",
      "実行中は上の進捗を確認できます。",
      "上の「最新情報を取得」で再試行してください。",
      "表で示す回答の右端に足す列です。",
      "左の変更を保存してから取り込んでください。",
      // 前が漢字でも「右」「左」は画面の配置（#6308 のレビュー）
      "画面右上のメニューから開きます。",
      "画面左側の一覧で選びます。",
      "一覧右端の操作で削除します。",
      "ボタン右の欄に入力します。",
    ]) {
      expect(PLACEMENT_WORDS.test(text), text).toBe(true);
    }
  });

  it("熟語の一部と、名前を挙げた対象との上下の関係（文書・階層の構造）は拾わない", () => {
    for (const text of [
      "2 文字以上の名前",
      "上下の矢印キーで移動します。",
      "左右の矢印キー",
      "業務上の意味を確認しました。",
      "原本上の位置を確認できません。",
      "却下の理由",
      "見出しの下の段落を 1 件の記録にします。",
      "節の下の区分を表す語です。",
      "{parent}を選ぶと、その下の{level}を表示します。",
    ]) {
      expect(PLACEMENT_WORDS.test(text), text).toBe(false);
    }
  });

  it("日本語と英数字の間の空白の抜けを拾い、「」の中（引用）は確かめない", () => {
    const entries = copyEntriesFrom({
      ok: "DB 接続テストを 3 製品で使います。",
      quoted: "「第1款」のような、節の下の区分です。",
      placeholder: "{count}/{max} 件",
      missing: "登録済みQ&Aの一覧",
      digits: "最大3件です",
      label: 1,
    });
    expect(entries.map((entry) => entry.key)).toEqual(["ok", "quoted", "placeholder", "missing", "digits"]);
    expect(findMissingScriptSpaces(entries)).toEqual(["missing = 登録済みQ&Aの一覧", "digits = 最大3件です"]);
    expect(findPlacementWordViolations(copyEntriesFrom({ a: "下の欄に入力します。", b: "節の下の区分" }, "X:"))).toEqual([
      "X:a = 下の欄に入力します。",
    ]);
  });

  it("欄・区画の説明の key を見分ける", () => {
    expect(isExplanationKey("settings.oci.helper.configFile")).toBe(true);
    expect(isExplanationKey("settings.model.defaults.textHelp")).toBe(true);
    expect(isExplanationKey("glossary.unavailable.hint")).toBe(true);
    expect(isExplanationKey("settings.oci.title")).toBe(false);
  });
});
