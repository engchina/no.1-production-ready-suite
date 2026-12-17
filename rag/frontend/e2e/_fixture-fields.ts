/** 詳細と一覧で返す項目が違う場合に、元の合成データを変えずに項目を取り除く。 */
export function withoutFields<T extends object, K extends keyof T>(source: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...source };
  for (const key of keys) delete copy[key];
  return copy;
}
