"""データ準備のコメント・アノテーション・ドメインの SQL をコードで組み立てる（#6355。D-6347）。

LLM は値（説明・同義語・単位・ドメインの案）だけを構造化出力で返し、`COMMENT ON`・
`ANNOTATIONS (...)`・ドメインの文はここで組み立てる。材料は共通の取得で保存したカタログの表
（構造・注釈・値の採取の結果）。

- "VALUES": 値の採取で全部の値がそろった列（異なる値が少なく、一意でなく、個人情報・除外でない）
- "JOIN COLUMN": 宣言された外部キー
- "DESCRIPTION": DB のコメント、無ければ共通の列の説明の段（`db_profiling.column_descriptions`）
- "ALIASES"・"UNITS": LLM（`AnnotationTermsResult`）
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .db_profiling.column_descriptions import (
    DescribeColumn,
    DescribeTable,
    TableDescriptions,
    column_line,
    lacks_description,
)
from .db_profiling.date_format import is_date_type
from .models import AnnotationOverwrite, SchemaAnnotation, SchemaColumn, SchemaTable
from .object_identity import OracleObjectIdentity

MetadataObjectKind = Literal["table", "view", "materialized_view"]
ORACLE_LITERAL_MAX_BYTES = 4000


def quote_identifier(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def quote_object(owner: str, name: str) -> str:
    return f"{quote_identifier(owner)}.{quote_identifier(name)}"


def quote_string(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def fit_bytes(value: str, limit: int = ORACLE_LITERAL_MAX_BYTES) -> str:
    """Oracle の文字列の上限（4000 バイト）に収める（UTF-8 の文字の途中で切らない）。"""
    encoded = value.encode("utf-8")
    if len(encoded) <= limit:
        return value
    return encoded[:limit].decode("utf-8", errors="ignore")


def comment_ddl_kind(kind: MetadataObjectKind) -> str:
    # 通常のビューのコメントは COMMENT ON TABLE で付ける。
    return "MATERIALIZED VIEW" if kind == "materialized_view" else "TABLE"


def annotation_ddl_kind(kind: MetadataObjectKind) -> str:
    return {"table": "TABLE", "view": "VIEW", "materialized_view": "MATERIALIZED VIEW"}[kind]


def sampled_values(column: SchemaColumn) -> list[str]:
    """LLM に渡してよい値の例（採取を許した列だけ。個人情報・除外の列は空）。"""
    profile = column.profile
    if profile is not None and profile.sampling != "sampled":
        return []
    return list(column.sample_values)


def complete_value_set(column: SchemaColumn) -> list[str]:
    """ "VALUES" に書ける全部の値（そろっていなければ空）。"""
    profile = column.profile
    if profile is None or profile.sampling != "sampled" or not profile.complete_values:
        return []
    if profile.is_unique:
        return []
    return list(column.sample_values)


def foreign_key_references(table: SchemaTable) -> dict[str, list[str]]:
    """列 → 参照先（`TABLE.COLUMN`。別の owner なら `OWNER.TABLE.COLUMN`）。"""
    references: dict[str, list[str]] = {}
    for detail in table.constraint_details:
        if detail.constraint_type != "R" or not detail.referenced_table:
            continue
        prefix = (
            f"{detail.referenced_owner}.{detail.referenced_table}"
            if detail.referenced_owner and detail.referenced_owner != table.owner
            else detail.referenced_table
        )
        for position, column_name in enumerate(detail.columns):
            if position < len(detail.referenced_columns):
                references.setdefault(column_name, []).append(
                    f"{prefix}.{detail.referenced_columns[position]}"
                )
    return references


def describe_table_input(table: SchemaTable) -> DescribeTable:
    """共通の列の説明の段の入力（表のコメントが表の名前だけなら、コメントが無いものとする）。"""
    references = foreign_key_references(table)
    return DescribeTable(
        owner_name=table.owner,
        table_name=table.table_name,
        comment=table_comment(table),
        columns=[
            DescribeColumn(
                name=column.column_name,
                data_type=column.data_type,
                comment=column.comment,
                sample_values=sampled_values(column),
                value_format=column.profile.value_format if column.profile else "",
                references=references.get(column.column_name, ()),
            )
            for column in table.columns
        ],
    )


def table_comment(table: SchemaTable) -> str:
    comment = table.comment.strip()
    return "" if lacks_description(table.table_name, comment) else comment


def column_description(column: SchemaColumn, generated: TableDescriptions | None) -> str:
    """DB のコメント（あれば正）か、共通の列の説明の段が書いた説明。"""
    if not lacks_description(column.column_name, column.comment):
        return column.comment.strip()
    if generated is None:
        return ""
    return generated.columns.get(column.column_name, "")


# ---------------------------------------------------------------- コメント


def comment_statements(
    table: SchemaTable,
    kind: MetadataObjectKind,
    generated: TableDescriptions | None,
) -> tuple[list[str], list[str]]:
    """コメントの無い表・列だけに COMMENT ON を作る（DB のコメントは正として残す）。

    `generated` が None（LLM を使わない・失敗した）ときは、名前をそのまま入れる（規則ベース）。
    """
    target = quote_object(table.owner, table.table_name)
    statements: list[str] = []
    kept: list[str] = []
    if not table_comment(table):
        value = (
            generated.table_description if generated is not None else table.table_name
        ) or table.table_name
        statements.append(
            f"COMMENT ON {comment_ddl_kind(kind)} {target} IS {quote_string(fit_bytes(value))};"
        )
    for column in table.columns:
        if not lacks_description(column.column_name, column.comment):
            kept.append(column.column_name)
            continue
        value = (
            generated.columns.get(column.column_name, "") if generated is not None else ""
        ) or column.column_name
        statements.append(
            f"COMMENT ON COLUMN {target}.{quote_identifier(column.column_name)} "
            f"IS {quote_string(fit_bytes(value))};"
        )
    warnings = (
        [
            f"{table.owner}.{table.table_name}: コメントがある列は残しました"
            f"（{len(kept)} 列）。変えるときは SQL を直してから実行してください。"
        ]
        if kept
        else []
    )
    return statements, warnings


# ---------------------------------------------------------------- アノテーション


class AnnotationTermsColumn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column_name: str = Field(description="物理名の列名（渡された列のどれか）")
    aliases: list[str] = Field(
        default_factory=list, description="利用者が質問で使う同義語（日本語と英語）"
    )
    units: str = Field(default="", description="金額・数量・時間の単位や通貨。根拠が無ければ空")


class AnnotationTermsResult(BaseModel):
    """LLM の出力: 表と列の同義語・単位（"ALIASES"・"UNITS" の値）。"""

    model_config = ConfigDict(extra="forbid")

    table_aliases: list[str] = Field(
        default_factory=list, description="表の同義語（2 回目以降の呼び出しでは空）"
    )
    columns: list[AnnotationTermsColumn] = Field(default_factory=list)


ANNOTATION_TERMS_SYSTEM_PROMPT = """\
## Step 1: 役割と目的を確かめる

あなたは、関係データベースの表と列に、Select AI（自然言語から SQL を作る機能）
が読む注釈の値を付けるデータアナリストです。渡された表と各列について、
同義語（ALIASES）と単位（UNITS）だけを返す。

## Step 2: 根拠を読んで値を書く

- 表名・列名・データ型・説明・値の例・値の形式・参照先を根拠にする。推測しない。
- aliases は、利用者が質問で使いそうな呼び方を日本語と英語で数個にする。物理名そのものは入れない。
- units は、金額・数量・長さ・時間などの単位や通貨が根拠から分かるときだけ書き、
  分からなければ空にする。
- 表の行に「表の同義語: 要」とあるときだけ table_aliases を書く。

## Step 3: 出力を確かめる

- 渡された列ごとに 1 件ずつ、物理名の列名をそのまま使って返す。"""


def annotation_terms_prompt(
    table: SchemaTable,
    columns: Sequence[SchemaColumn],
    descriptions: Mapping[str, str],
    *,
    ask_table_aliases: bool,
    table_description: str,
) -> str:
    references = foreign_key_references(table)
    lines = [
        f"表: {table.owner}.{table.table_name}"
        + (f"（説明: {table_description}）" if table_description else "")
        + ("（表の同義語: 要）" if ask_table_aliases else ""),
        "列:",
    ]
    for column in columns:
        line = column_line(
            DescribeColumn(
                name=column.column_name,
                data_type=column.data_type,
                sample_values=sampled_values(column),
                value_format=column.profile.value_format if column.profile else "",
                references=references.get(column.column_name, ()),
            ),
            is_date=is_date_type(column.data_type),
        )
        description = descriptions.get(column.column_name, "")
        lines.append(f"{line}; 説明: {description}" if description else line)
    return "\n".join(lines)


@dataclass(slots=True)
class AnnotationTerms:
    table_aliases: list[str] = field(default_factory=list)
    columns: dict[str, AnnotationTermsColumn] = field(default_factory=dict)


@dataclass(slots=True)
class AnnotationPlan:
    statements: list[str] = field(default_factory=list)
    overwrites: list[AnnotationOverwrite] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def _existing(annotations: Sequence[SchemaAnnotation]) -> dict[str, str]:
    return {item.name.upper(): item.value for item in annotations}


def _annotation_items(
    values: Sequence[tuple[str, str]],
    existing: Mapping[str, str],
    *,
    object_name: str,
    column_name: str,
    plan: AnnotationPlan,
) -> list[str]:
    """変わる値だけを `ADD OR REPLACE "NAME" 'value'` にし、上書きする所を記録する。"""
    items: list[str] = []
    for name, raw_value in values:
        value = fit_bytes(raw_value.strip())
        if not value:
            continue
        current = existing.get(name.upper())
        if current == value:
            continue
        if current is not None:
            plan.overwrites.append(
                AnnotationOverwrite(
                    object_name=object_name,
                    column_name=column_name,
                    annotation_name=name,
                    current_value=current,
                    proposed_value=value,
                )
            )
        items.append(f"ADD OR REPLACE {quote_identifier(name)} {quote_string(value)}")
    return items


def annotation_plan(
    table: SchemaTable,
    kind: MetadataObjectKind,
    generated: TableDescriptions | None,
    terms: AnnotationTerms | None,
) -> AnnotationPlan:
    """表・ビュー・列の annotation の文（変わらない値は作らない）。

    MV の列には付けない。ドメインが付いた列は、ドメインから "DESCRIPTION" などを継承するため、
    表に固有の "JOIN COLUMN" だけを付ける。
    """
    plan = AnnotationPlan()
    object_name = f"{table.owner}.{table.table_name}"
    target = f"ALTER {annotation_ddl_kind(kind)} {quote_object(table.owner, table.table_name)}"
    table_values = [
        (
            "DESCRIPTION",
            table_comment(table) or (generated.table_description if generated else ""),
        ),
        ("ALIASES", ", ".join(terms.table_aliases) if terms else ""),
    ]
    items = _annotation_items(
        table_values,
        _existing(table.annotations),
        object_name=object_name,
        column_name="",
        plan=plan,
    )
    if items:
        plan.statements.append(f"{target} ANNOTATIONS ({', '.join(items)});")
    if kind == "materialized_view":
        return plan
    references = foreign_key_references(table)
    domain_columns: list[str] = []
    for column in table.columns:
        join = references.get(column.column_name, [])
        join_value = "; ".join(f"Join with {reference}." for reference in join)
        if column.domain_name:
            domain_columns.append(column.column_name)
            values = [("JOIN COLUMN", join_value)]
        else:
            column_terms = terms.columns.get(column.column_name) if terms else None
            values = [
                ("DESCRIPTION", column_description(column, generated)),
                ("ALIASES", ", ".join(column_terms.aliases) if column_terms else ""),
                ("VALUES", ", ".join(complete_value_set(column))),
                ("UNITS", column_terms.units if column_terms else ""),
                ("JOIN COLUMN", join_value),
            ]
        items = _annotation_items(
            values,
            _existing(column.annotations),
            object_name=object_name,
            column_name=column.column_name,
            plan=plan,
        )
        if items:
            plan.statements.append(
                f"{target} MODIFY ({quote_identifier(column.column_name)} "
                f"ANNOTATIONS ({', '.join(items)}));"
            )
    if domain_columns:
        plan.warnings.append(
            f'{object_name}: ドメインが付いた列は "JOIN COLUMN" だけを付けます'
            f"（ドメインから継承するため）: {', '.join(domain_columns)}"
        )
    return plan


# ---------------------------------------------------------------- ドメイン


class DomainProposalColumn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    table_name: str = Field(description="OWNER.TABLE の形の表の名前（渡された表のどれか）")
    column_name: str = Field(description="物理名の列名")


class DomainProposal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(description="ドメインの名前（英大文字・数字・_。末尾は _D）")
    description: str = Field(default="", description="ドメインが表す業務の値の説明 1 文")
    aliases: list[str] = Field(default_factory=list, description="日本語と英語の同義語")
    units: str = Field(default="", description="単位や通貨。根拠が無ければ空")
    columns: list[DomainProposalColumn] = Field(default_factory=list)
    restrict_to_observed_values: bool = Field(
        default=False,
        description="採取した全部の値に限るか（値の一覧が「全部の値」の列だけ真にできる）",
    )


class DomainProposalResult(BaseModel):
    """LLM の出力: 作るドメインの案（文はコードが組み立てる）。"""

    model_config = ConfigDict(extra="forbid")

    domains: list[DomainProposal] = Field(default_factory=list)


class DomainTermsItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    domain_name: str = Field(description="OWNER.NAME の形の既存ドメインの名前")
    description: str = ""
    aliases: list[str] = Field(default_factory=list)
    units: str = ""


class DomainTermsResult(BaseModel):
    """LLM の出力: 既存ドメインの注釈の値（更新）。"""

    model_config = ConfigDict(extra="forbid")

    domains: list[DomainTermsItem] = Field(default_factory=list)


DOMAIN_PROPOSAL_SYSTEM_PROMPT = """\
## Step 1: 役割と目的を確かめる

あなたは Oracle AI Database の SQL ドメインを設計するデータアナリストです。渡された表の列から、
同じ業務の値（顧客 ID・地域・状態・金額など）を表す列をまとめ、
1 ドメイン = 1 業務の値の案を返す。SQL は書かない。

## Step 2: 案を作る

- 複数の表で同じ意味を持つ列は、同じドメインにまとめる。
- 「DOMAIN=」が付いた列と、ビューの列は入れない。
- 型の違う列を同じドメインに入れない。
- 値の一覧が「全部の値」とある列だけ、restrict_to_observed_values を真にできる。真にするのは、
  その値の一覧が業務の取りうる値を表すと根拠から分かるときだけ。
- description・aliases（日本語と英語）・units は、列名・説明・値の例を根拠にし、推測しない。

## Step 3: 出力を確かめる

- table_name は渡された OWNER.TABLE の名前、column_name は物理名の列名をそのまま使う。
- 案が無ければ domains を空にする。"""


DOMAIN_TERMS_SYSTEM_PROMPT = """\
## Step 1: 役割と目的を確かめる

あなたは Oracle AI Database の SQL ドメインに、
Select AI が読む注釈の値を付けるデータアナリストです。渡された既存ドメインごとに、
説明（description）・同義語（aliases。日本語と英語）・単位（units）だけを返す。

## Step 2: 根拠を読んで値を書く

- ドメインの型・制約・既存の注釈・関連付いた列の説明と値の例を根拠にし、推測しない。
- units は根拠から分かるときだけ書き、分からなければ空にする。

## Step 3: 出力を確かめる

- domain_name は渡された OWNER.NAME をそのまま使い、ドメインごとに 1 件返す。"""


def domain_table_lines(table: SchemaTable, generated: TableDescriptions | None = None) -> str:
    """ドメインの案の入力（表ごとの列の行）。"""
    references = foreign_key_references(table)
    lines = [f"表: {table.owner}.{table.table_name}"]
    for column in table.columns:
        line = column_line(
            DescribeColumn(
                name=column.column_name,
                data_type=column.data_type,
                sample_values=sampled_values(column),
                value_format=column.profile.value_format if column.profile else "",
                references=references.get(column.column_name, ()),
            ),
            is_date=is_date_type(column.data_type),
        )
        facts = []
        description = column_description(column, generated)
        if description:
            facts.append(f"説明: {description}")
        if complete_value_set(column):
            facts.append("値の一覧: 全部の値")
        if column.domain_name:
            facts.append(f"DOMAIN={column.domain_name}")
        lines.append(f"{line}; {'; '.join(facts)}" if facts else line)
    return "\n".join(lines)


_DOMAIN_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_$#]{0,127}$")
_CHAR_TYPE_RE = re.compile(r"^(N?VARCHAR2|N?CHAR|VARCHAR)\((\d+)( CHAR| BYTE)?\)$")
_NUMBER_LITERAL_RE = re.compile(r"^-?\d+(?:\.\d+)?$")


def shared_domain_type(types: Sequence[str]) -> str:
    """列の型からドメインの型を決める（同じ型。文字型だけは長さの最小。合わなければ空）。

    ドメインの長さは列の長さ以下でないと関連付けられないため、文字型は最も短い列に合わせる。
    """
    if not types or any(not item for item in types):
        return ""
    if len(set(types)) == 1:
        return types[0]
    matches = [_CHAR_TYPE_RE.match(item) for item in types]
    if all(matches):
        heads = {(match.group(1), match.group(3) or "") for match in matches if match}
        if len(heads) == 1:
            base, unit = next(iter(heads))
            length = min(int(match.group(2)) for match in matches if match)
            return f"{base}({length}{unit})"
    return ""


def domain_check_condition(data_type: str, values: Sequence[str]) -> str:
    """採取した全部の値から `VALUE IN (...)` を作る（数値の型で数値でない値があれば空）。"""
    if not values:
        return ""
    numeric = data_type.startswith(("NUMBER", "FLOAT", "BINARY_"))
    if numeric:
        if not all(_NUMBER_LITERAL_RE.match(value) for value in values):
            return ""
        literals = list(values)
    elif data_type.startswith(("VARCHAR", "NVARCHAR", "CHAR", "NCHAR")):
        literals = [quote_string(value) for value in values]
    else:
        return ""
    condition = f"VALUE IN ({', '.join(literals)})"
    return condition if len(condition.encode("utf-8")) <= ORACLE_LITERAL_MAX_BYTES else ""


@dataclass(slots=True)
class ProposedDomain:
    owner: str
    name: str
    data_type: str
    constraints: list[str]
    annotations: list[tuple[str, str]]
    columns: list[tuple[OracleObjectIdentity, str]]


def validate_domain_proposals(
    proposals: Sequence[DomainProposal],
    tables: Mapping[str, SchemaTable],
    *,
    data_type_for: Callable[[str], str],
) -> tuple[list[ProposedDomain], list[str]]:
    """LLM の案を、選んだ表の列・型・値の採取の結果で確かめてドメインにする。

    `tables` は `OWNER.TABLE`（表示の名前）→ 表（表だけ。ビューは入れない）。
    `data_type_for` は列の型 → ドメインに使える型（使えなければ空）の関数。
    """
    domains: list[ProposedDomain] = []
    warnings: list[str] = []
    used: set[tuple[str, str]] = set()
    names: set[tuple[str, str]] = set()
    for proposal in proposals:
        name = proposal.name.strip().upper()
        if not _DOMAIN_NAME_RE.match(name):
            warnings.append(f"ドメインの名前が使えないため外しました: {proposal.name}")
            continue
        members: list[tuple[SchemaTable, SchemaColumn]] = []
        for ref in proposal.columns:
            table = tables.get(ref.table_name.strip())
            column = (
                next((item for item in table.columns if item.column_name == ref.column_name), None)
                if table is not None
                else None
            )
            key = (ref.table_name.strip(), ref.column_name)
            if table is None or column is None or column.domain_name or key in used:
                continue
            members.append((table, column))
            used.add(key)
        if not members:
            warnings.append(f"{name}: 選んだ表の列に当たらないため外しました。")
            continue
        owner = members[0][0].owner
        if (owner, name) in names:
            warnings.append(f"{name}: 同じ名前の案が重なったため外しました。")
            continue
        data_type = shared_domain_type([data_type_for(column.data_type) for _, column in members])
        if not data_type:
            warnings.append(f"{name}: 列の型がそろわないため外しました。")
            continue
        observed: list[str] = []
        complete = all(complete_value_set(column) for _, column in members)
        if complete:
            for _, column in members:
                for value in complete_value_set(column):
                    if value not in observed:
                        observed.append(value)
        constraints: list[str] = []
        if proposal.restrict_to_observed_values and complete:
            condition = domain_check_condition(data_type, observed)
            if condition:
                constraints.append(condition)
        annotations = [
            ("DESCRIPTION", proposal.description.strip()),
            ("ALIASES", ", ".join(item.strip() for item in proposal.aliases if item.strip())),
            ("UNITS", proposal.units.strip()),
            ("VALUES", ", ".join(observed) if complete else ""),
        ]
        names.add((owner, name))
        domains.append(
            ProposedDomain(
                owner=owner,
                name=name,
                data_type=data_type,
                constraints=constraints,
                annotations=[(key, fit_bytes(value)) for key, value in annotations if value],
                columns=[
                    (
                        OracleObjectIdentity(owner=table.owner, object_name=table.table_name),
                        column.column_name,
                    )
                    for table, column in members
                ],
            )
        )
    return domains, warnings


def domain_annotations_clause(values: Sequence[tuple[str, str]]) -> str:
    items = [
        f"ADD OR REPLACE {quote_identifier(name)} {quote_string(fit_bytes(value))}"
        for name, value in values
        if value
    ]
    return f"ANNOTATIONS ({', '.join(items)})" if items else ""
