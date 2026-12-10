---
id: D-6302
status: approved
decided: 2026-12-10
issue: 6302
guards:
  - rag/frontend/e2e/a11y.nightly.spec.ts
  - nl2sql/frontend/tests/e2e/a11y.nightly.spec.ts
  - agent/frontend/e2e/a11y.nightly.spec.ts
---

# D-6302 アクセシビリティの基準は WCAG 2.2 の A・AA（AAA は目標にしない）

## 決定

3 製品と共通の画面のアクセシビリティの基準は、WCAG 2.2 の A と AA の達成基準にする。機械の検査（3 製品の `a11y.nightly.spec.ts` の axe）は 2.0・2.1・2.2 の A・AA の tag（`wcag2a`・`wcag2aa`・`wcag21a`・`wcag21aa`・`wcag22a`・`wcag22aa`）で流し、serious / critical を失敗にする（#6290）。AAA の達成基準は目標にせず、検査の対象にも入れない。

## 理由

- AA は公共・企業の調達と各国の法令（日本の JIS X 8341-3、米国の Section 508、欧州の EN 301 549）が求める水準で、業務の画面の基準として足りる。
- AAA は W3C 自身が「サイト全体の目標にすることは勧めない」としている。コントラスト 7:1・読む力の水準・手話の付与など、業務の画面（表・SQL・識別子が多い）では全部を満たせない基準を含む。
- 2.2 で足された AA の基準（フォーカスが隠れない・ドラッグの代わり・操作の大きさ・同じ場所の助け・入力の重複・認証の手間）は、業務の画面に当てはまる。

## 採らなかった案

- AAA を目標にする: 上の理由。個別の AAA の基準（たとえば 2.4.13 フォーカスの見た目）が利用者の役に立つなら、その基準だけを部品の決定（`platform/docs/design-system/`）として採る。
- WCAG 2.1 の A・AA のまま: 2.2 の AA の基準（2.5.8 など）が抜ける。

## AI への指示

- a11y の検査の tag を 2.1 以下に戻す提案、AAA の tag（`wcag2aaa` など）を足す提案をしない。
- 新しい画面・部品は 2.2 の A・AA を満たす。axe が確かめない基準（2.4.11・2.5.7・3.2.6・3.3.7・3.3.8 など）は、基準と確かめ方の対応表（`platform/docs/design-system/quality-standards.md`）の「手の確認」「AI のレビュー」で確かめる。
- 「AAA に合わせて色を濃くする」などの見た目の変更を、この決定を理由にしない（UI の色は今の配色を保つ）。

## 守るテスト

- `rag/frontend/e2e/a11y.nightly.spec.ts`（D-6302。`WCAG_TAGS`）
- `nl2sql/frontend/tests/e2e/a11y.nightly.spec.ts`（D-6302。`WCAG_TAGS`）
- `agent/frontend/e2e/a11y.nightly.spec.ts`（D-6302。`WCAG_TAGS`）
