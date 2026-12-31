// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  FieldActionRow,
  FIELD_WIDTH_REM,
  FORM_GRID_TWO_COLUMN_MIN_REM,
  FormGrid,
  placeholderOverflows,
  SearchableMultiSelect,
  SelectField,
  TextareaField,
} from "../src";
import { fieldContentWidth } from "../src/components/ui/placeholder-fit";

// #1891: 幅の基準（TextareaField・SearchableMultiSelect の width、FormGrid の最大幅）と placeholder の切れの判定。

describe("placeholderOverflows", () => {
  it("1 行の欄は文字の幅が内側の幅を超えたら切れる（1px は丸めの許容）", () => {
    expect(placeholderOverflows({ lineWidths: [120], availableWidth: 120, multiline: false })).toBe(false);
    expect(placeholderOverflows({ lineWidths: [121], availableWidth: 120, multiline: false })).toBe(false);
    expect(placeholderOverflows({ lineWidths: [122], availableWidth: 120, multiline: false })).toBe(true);
  });

  it("複数行の欄は折り返した行の高さが内側の高さを超えたら切れる", () => {
    // 幅 100px に 250px の文 → 3 行 × 20px = 60px
    expect(
      placeholderOverflows({ lineWidths: [250], availableWidth: 100, multiline: true, lineHeight: 20, availableHeight: 60 })
    ).toBe(false);
    expect(
      placeholderOverflows({ lineWidths: [250], availableWidth: 100, multiline: true, lineHeight: 20, availableHeight: 40 })
    ).toBe(true);
    // 改行で分けた行も数える
    expect(
      placeholderOverflows({ lineWidths: [10, 10, 10], availableWidth: 100, multiline: true, lineHeight: 20, availableHeight: 40 })
    ).toBe(true);
  });

  it("測れない（幅 0）ときは切れていない扱い", () => {
    expect(placeholderOverflows({ lineWidths: [500], availableWidth: 0, multiline: false })).toBe(false);
  });

  it("number の欄は上下の矢印の幅も内側の幅から引く（appearance: textfield で矢印を消した欄は引かない。#5402）", () => {
    const style = { paddingLeft: "12px", paddingRight: "12px", borderLeftWidth: "1px", borderRightWidth: "1px", appearance: "auto" };
    const input = (type: string) => Object.assign(document.createElement("input"), { type });
    const sized = (element: HTMLInputElement) => {
      Object.defineProperty(element, "offsetWidth", { value: 112 });
      return element;
    };
    // xs（112px）: text は 112 − 2 − 24 = 86px、number は矢印の 16px も引いて 70px。
    expect(fieldContentWidth(sized(input("text")), style)).toBe(86);
    expect(fieldContentWidth(sized(input("number")), style)).toBe(70);
    expect(fieldContentWidth(sized(input("number")), { ...style, appearance: "textfield" })).toBe(86);
  });
});

describe("幅の段（#1891）", () => {
  it("段の値はトークンと同じ", () => {
    expect(FIELD_WIDTH_REM).toEqual({ xs: 8, sm: 12, md: 20, lg: 28 });
  });

  it("TextareaField は width で段の幅になり、既定は親の幅いっぱい", () => {
    const narrow = renderToStaticMarkup(<TextareaField id="reason" label="理由" width="lg" />);
    expect(narrow).toContain("sm:w-[var(--field-width-lg)]");
    const full = renderToStaticMarkup(<TextareaField id="sql" label="SQL" />);
    expect(full).not.toContain("--field-width-");
  });

  it("SearchableMultiSelect は width で部品全体が段の幅になる", () => {
    const html = renderToStaticMarkup(
      <SearchableMultiSelect id="kb" label="ナレッジベース" options={[]} value={[]} onValueChange={() => undefined} width="lg" />
    );
    expect(html).toContain("sm:w-[var(--field-width-lg)]");
  });

  it("FormGrid はフォームの最大幅（--form-max-width）で止め、既定は lg の欄 2 つが入る 57.5rem 以上で 2 列（#1891 段 5）", () => {
    const html = renderToStaticMarkup(
      <FormGrid>
        <span>a</span>
      </FormGrid>
    );
    expect(html).toContain("max-w-[var(--form-max-width)]");
    expect(html).toContain("@[57.5rem]:grid-cols-2");
    // 以前の境（42rem）では、42〜57.5rem の間のセル（約 20〜28rem）に lg の欄が入らずセルの幅で切られた。
    expect(html).not.toContain("@2xl:grid-cols-2");
    // 境 = lg（28rem）× 2 + 列の間（gap-x-6 = 1.5rem）。
    expect(FORM_GRID_TWO_COLUMN_MIN_REM).toBe(FIELD_WIDTH_REM.lg * 2 + 1.5);
    expect(html).toContain("gap-x-section");
    // 画面固有の列（className の grid-cols-*）を渡したら、既定の 2 列は付けない（広い境の既定が後から上書きしない）。
    const custom = renderToStaticMarkup(<FormGrid className="@2xl:grid-cols-[minmax(0,1fr)_auto]" />);
    expect(custom).not.toContain("@[57.5rem]:grid-cols-2");
    expect(custom).toContain("@2xl:grid-cols-[minmax(0,1fr)_auto]");
    expect(renderToStaticMarkup(<FormGrid className="gap-y-6" />)).toContain("@[57.5rem]:grid-cols-2");
    // 1 列のときも minmax(0, 1fr) の列（中身の最小幅で横にはみ出さない）。
    expect(html).toContain("grid-cols-1");
    expect(renderToStaticMarkup(<FormGrid columns={1} />)).not.toContain("grid-cols-2");
    expect(renderToStaticMarkup(<FormGrid columns={1} />)).toContain("grid-cols-1");
  });

  it("FormGrid は 60rem を中の grid に付け、外枠（@container）は置き場所の全幅。既定の 2 列だけ行に 1 つの項目の印を持つ（#5817）", () => {
    const html = renderToStaticMarkup(
      <FormGrid className="px-3">
        <span>a</span>
      </FormGrid>
    );
    // 外枠は置き場所の全幅（行に 1 つの欄の補足が、外枠の幅 100cqw まで広がる）。
    expect(html).toMatch(/^<div class="@container w-full min-w-0" data-form-grid="2" data-form-grid-width="form">/);
    // 60rem で止めるのは中の grid（className と同じ要素）。
    expect(html).toMatch(/<div data-form-grid-lone="" class="[^"]*max-w-\[var\(--form-max-width\)\][^"]*px-3/);
    // prompt 専用の区画（width="full"）は止めない。
    expect(renderToStaticMarkup(<FormGrid width="full" />)).not.toContain("max-w-[var(--form-max-width)]");
    // 行に 1 つの項目の規則（structure/form-grid.css）は既定の 2 列だけ。1 列・画面固有の列には付けない。
    expect(renderToStaticMarkup(<FormGrid columns={1} />)).not.toContain("data-form-grid-lone");
    expect(renderToStaticMarkup(<FormGrid className="@2xl:grid-cols-[minmax(0,1fr)_auto]" />)).not.toContain(
      "data-form-grid-lone"
    );
  });

  it("FieldActionRow の fit は欄を段の幅のまま置き、操作を欄の直後に並べる（既定は欄が行の残りを埋める）", () => {
    const fill = renderToStaticMarkup(
      <FieldActionRow actions={<button type="button">取得</button>}>
        <span>欄</span>
      </FieldActionRow>
    );
    expect(fill).toContain("flex-1 [&amp;&gt;*]:w-full");
    const fit = renderToStaticMarkup(
      <FieldActionRow fit actions={<button type="button">取得</button>}>
        <span>欄</span>
      </FieldActionRow>
    );
    expect(fit).not.toContain("flex-1");
    expect(fit).toContain("max-w-full");
    // FormGrid の 2 列で行に 1 つの行は外枠を置き場所の行の幅まで広げ（footer の補足がその幅で折り返す）、
    // 入力欄と操作の行は広げない（#5817。ほかの置き場所では変数が 0）。
    expect(fill).toMatch(/^<div class="min-w-0 space-y-action -mr-\[var\(--form-grid-row-extend\)\] \[--field-row-extend:var\(--form-grid-row-extend\)\]"/);
    expect(fill).toContain('class="flex min-w-0 max-w-[calc(100%_-_var(--field-row-extend,0px))] flex-col');
  });

  it("SelectField は未選択の placeholder に目印を付ける（e2e の切れの検査が見る）", () => {
    const empty = renderToStaticMarkup(
      <SelectField id="s" label="状態" value="" placeholder="状態を選択" options={[{ value: "a", label: "A" }]} onValueChange={() => undefined} />
    );
    expect(empty).toContain("data-field-placeholder");
    const chosen = renderToStaticMarkup(
      <SelectField id="s" label="状態" value="a" options={[{ value: "a", label: "A" }]} onValueChange={() => undefined} />
    );
    expect(chosen).not.toContain("data-field-placeholder");
  });
});
