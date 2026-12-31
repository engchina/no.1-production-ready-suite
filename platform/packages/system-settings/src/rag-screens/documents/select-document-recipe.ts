import type { DocumentRecipeView } from "../lib/api";

/**
 * URL の `?recipe=` で選んだ処理レシピ。無い・見つからないときは先頭のレシピ。
 * 文書詳細の見出し（PageHeader の状態）と本文（DocumentWorkspace）で同じレシピを指す（#581）。
 */
export function selectDocumentRecipe(
  recipes: readonly DocumentRecipeView[] | undefined,
  requestedRecipeId: string | null
): DocumentRecipeView | null {
  return recipes?.find((recipe) => recipe.recipe_id === requestedRecipeId) ?? recipes?.[0] ?? null;
}
