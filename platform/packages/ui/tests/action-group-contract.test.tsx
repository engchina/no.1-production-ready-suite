import { Save } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TEXT_ICON_SIZE } from "../src/components/ui/text-icon";
import { Button, PageHeader, type PageHeaderAction } from "../src";

it("ヘッダーは危険操作、補助操作、作業開始の境界だけに区切りを置く", () => {
  const kinds = ["danger", "utility", "secondary", "primary"] as const;
  for (let mask = 1; mask < 16; mask++) {
    const actions: PageHeaderAction[] = kinds.filter((_, i) => mask & (1 << i)).map((kind) => ({
      id: kind, kind, label: kind, icon: Save, onClick: () => undefined,
    }));
    const html = renderToStaticMarkup(<PageHeader title="操作" actions={[...actions].reverse()} />);
    const actual = Array.from(html.matchAll(/data-testid="page-actions-separator"|<button\b[^>]*>(.*?)<\/button>/g),
      (match) => match[1]?.replace(/<[^>]*>/g, "") ?? "|");
    const expected = actions.flatMap(({ kind }, index) => index === 0 ||
      (kind === "primary" && actions[index - 1].kind === "secondary") ? [kind] : ["|", kind]);
    expect(actual).toEqual(expected);
  }
});

it("共有ボタンのアイコンは大きさ・処理中の状態によらず 16px 四方", () => {
  for (const size of ["sm", "md", "lg"] as const) {
    for (const loading of [true, false]) {
      const html = renderToStaticMarkup(<Button size={size} loading={loading} icon={Save}>保存</Button>);
      const icon = html.match(/<svg\b[^>]*>/)?.[0];
      expect(icon).toContain('width="16"');
      expect(icon).toContain('height="16"');
    }
  }
});

it("補足の文字に添えるアイコンは文字と同じ寸法を使う", () => {
  expect(TEXT_ICON_SIZE).toEqual({ xs: 12, sm: 14 });
});
