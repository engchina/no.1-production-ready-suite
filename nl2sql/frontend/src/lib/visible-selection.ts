export type VisibleSelectionKey = string | number;

export function selectedVisibleKey<T, K extends VisibleSelectionKey>(
  items: readonly T[],
  selectedKey: K | null | undefined,
  getKey: (item: T) => K
) {
  const keys = items.map(getKey);
  if (selectedKey != null && keys.includes(selectedKey)) return selectedKey;
  return keys[0] ?? null;
}
