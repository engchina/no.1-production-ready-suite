import {
  formatDbAdminObjectPart,
  splitIdentifierParts,
} from "@production-ready/system-settings/sql-screens/dbObjectIdentity";

export {
  formatDbAdminObjectPart,
  type DbObjectNameSource,
  formatDbObjectName,
  formatDbObjectPart,
  normalizeDbObjectKey,
  dbObjectKeyTokens,
  sqlIdentifierToken,
} from "@production-ready/system-settings/sql-screens/dbObjectIdentity";
export interface DbAdminObjectTarget {
  owner: string;
  name: string;
  qualifiedName: string;
}


/**
 * DeepSec のデータ権限で保存・送信する識別子 1 部分（owner / object / column）を正規化する。
 *
 * backend `canonical_object_part` と同じ規則: `"..."` は大文字小文字を保ち、引用されていない値は
 * Oracle と同じく大文字として扱う。保存済みの値はすでに canonical token なので変わらない。
 * 表示・比較用のため例外を投げず、壊れた値はそのまま返す（保存時に backend が拒否する）。
 */
export function normalizeDbIdentifierToken(value: string | null | undefined): string {
  try {
    return formatDbAdminObjectPart(value ?? "");
  } catch {
    return (value ?? "").trim();
  }
}


/**
 * canonical な `OWNER.OBJECT` を owner / object の token に分ける。dot を含む引用名も壊さない。
 * 2 部分でない・引用符が壊れている場合は null。
 */
export function splitDbObjectName(value: string): { owner: string; name: string } | null {
  try {
    const parts = splitIdentifierParts(value);
    if (parts.length !== 2) return null;
    return { owner: formatDbAdminObjectPart(parts[0]), name: formatDbAdminObjectPart(parts[1]) };
  } catch {
    return null;
  }
}


/**
 * DeepSec のデータ権限（`target_owner` / `target_object` / `resource_code`）の表示名・比較キー。
 * backend は各部を canonical token（引用が必要な名前だけ `"..."`）で保存するので、各部を
 * `normalizeDbIdentifierToken` で揃えて単純連結する。引用が不要な名前は従来のキー（大文字の
 * `OWNER.OBJECT`）と一致し、引用名は大文字化しないため大文字の同名表と取り違えない。
 */
export function formatEntitlementTargetName(entitlement: {
  target_owner?: string | null;
  target_object?: string | null;
  resource_code?: string | null;
}): string {
  const owner = normalizeDbIdentifierToken(entitlement.target_owner);
  const object = normalizeDbIdentifierToken(entitlement.target_object);
  if (owner && object) return `${owner}.${object}`;
  const resource = (entitlement.resource_code ?? "").trim();
  if (!resource) return "";
  const parts = splitDbObjectName(resource);
  if (parts) return `${parts.owner}.${parts.name}`;
  return resource.includes('"') ? resource : resource.toUpperCase();
}


export function parseDbAdminObjectTarget(value: string, owner = ""): DbAdminObjectTarget {
  const parts = splitIdentifierParts(value);
  const ownerPart =
    parts.length >= 2 ? formatDbAdminObjectPart(parts[0]) : formatDbAdminObjectPart(owner);
  const namePart = formatDbAdminObjectPart(parts.length >= 2 ? parts.slice(1).join(".") : value);
  return {
    owner: ownerPart,
    name: namePart,
    qualifiedName: ownerPart ? `${ownerPart}.${namePart}` : namePart,
  };
}
