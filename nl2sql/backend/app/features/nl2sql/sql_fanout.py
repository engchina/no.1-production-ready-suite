"""一対多の結合のあとの重複計数を、表の一意のキーで見つける（#6480）。

集計する列の表（一の側）に、結合の条件の列で一意にならない別の表（多の側）を結合すると、
一の側の行が多の側の行数だけ重なり、SUM / AVG / COUNT(列) が重複して数える。判定は SQL の構造と
表の一意のキー（強制された主キー・一意制約、実データで確かめた一意、意味層の結合の基数）だけで行い、
特定の表・列・語をコードに書かない。`COUNT(*)`・`DISTINCT`・`EXISTS`・先に集計した部分問い合わせは
重複を数えないので違反にしない。名前を解決できない・キーが分からない形は「未検査」とし、止めない。
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Literal, cast

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError
from sqlglot.optimizer.scope import Scope, traverse_scope

from .models import SchemaTable
from .object_identity import catalog_match_key
from .ontology_sql_validation import identifier_token, physical_table, validated_sql

Uniqueness = Literal["unique", "not_unique", "candidate", "unknown"]


@dataclass
class TableKeys:
    """表ごとの一意のキー（列の照合 token の集合）。"""

    confirmed: list[frozenset[str]] = field(default_factory=list)
    candidate: list[frozenset[str]] = field(default_factory=list)


@dataclass(frozen=True)
class FanoutFinding:
    aggregate: str
    one_side: str
    many_side: str
    join_columns: tuple[str, ...]

    def message(self) -> str:
        columns = "・".join(self.join_columns) or "なし"
        return (
            f"SQL_FANOUT_DUPLICATE_COUNT: {self.aggregate} が集計する {self.one_side} の行は、"
            f"{self.many_side} と結合した列（{columns}）で 1 行に定まらないため、"
            "重複して数えます。多の側は EXISTS で絞るか、部分問い合わせで先に集計してから結合し、"
            "一の側の行を 1 回だけ数えてください。"
        )


@dataclass
class FanoutReport:
    violations: list[FanoutFinding] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    unchecked: list[str] = field(default_factory=list)


def catalog_table_keys(tables: Iterable[SchemaTable]) -> dict[str, TableKeys]:
    """強制された主キー・一意制約は確定、強制されない制約は候補、実データで一意の列は確定。"""

    keys: dict[str, TableKeys] = {}
    for table in tables:
        entry = keys.setdefault(catalog_match_key(table.owner, table.table_name), TableKeys())
        for constraint in table.constraint_details:
            if constraint.constraint_type not in {"P", "U"} or not constraint.columns:
                continue
            columns = frozenset(catalog_match_key(c) for c in constraint.columns)
            enforced = constraint.status.upper() == "ENABLED" and (
                (constraint.validated or "VALIDATED").upper() == "VALIDATED"
            )
            (entry.confirmed if enforced else entry.candidate).append(columns)
        for column in table.columns:
            if column.profile and column.profile.is_unique:
                entry.confirmed.append(frozenset({catalog_match_key(column.column_name)}))
    return keys


def _conjuncts(node: exp.Expression | None) -> list[exp.Expression]:
    if node is None:
        return []
    return (
        [cast(exp.Expression, n) for n in node.flatten()] if isinstance(node, exp.And) else [node]
    )


def _derived_keys(scope: Scope) -> list[frozenset[str]] | None:
    select = scope.expression
    if not isinstance(select, exp.Select):
        return None
    names = {p.alias_or_name: p.unalias() for p in select.selects}
    if select.args.get("distinct") is not None:
        return [frozenset(identifier_token(n) for n in names)]
    group = select.args.get("group")
    if group is None:
        if any(p.find(exp.AggFunc) is not None for p in select.selects):
            return [frozenset()]  # 集計だけの部分問い合わせは 1 行
        return None
    grouped = {g.sql() for g in group.expressions}
    outputs = frozenset(identifier_token(n) for n, value in names.items() if value.sql() in grouped)
    return [outputs] if len(outputs) == len(group.expressions) else None


def may_fan_out(sql: str) -> bool:
    """結合と SUM / AVG / COUNT の両方がある SQL だけ、表の定義を読んで検査する。"""

    try:
        trees = sqlglot.parse(sql, read="oracle")
    except SqlglotError:
        return True  # 解析できない SQL は fanout_report が未検査にする
    return any(
        tree is not None
        and tree.find(exp.Join) is not None
        and tree.find(exp.Sum, exp.Avg, exp.Count) is not None
        for tree in trees
    )


def fanout_report(
    sql: str,
    tables: Sequence[SchemaTable],
    extra_keys: dict[str, TableKeys] | None = None,
) -> FanoutReport:
    """生成した SQL の重複計数を調べる。`extra_keys` は意味層の結合の基数から得たキー。"""

    report = FanoutReport()
    physical = {
        catalog_match_key(t.owner, t.table_name): {
            catalog_match_key(c.column_name) for c in t.columns
        }
        for t in tables
    }
    keys = catalog_table_keys(tables)
    for name, more in (extra_keys or {}).items():
        entry = keys.setdefault(name, TableKeys())
        entry.confirmed.extend(more.confirmed)
        entry.candidate.extend(more.candidate)
    try:
        trees = sqlglot.parse(sql, read="oracle")
        if len(trees) != 1 or trees[0] is None:
            raise ValueError
        tree = validated_sql(cast(exp.Expression, trees[0]), physical)
        scopes = traverse_scope(tree)
    except (SqlglotError, ValueError, KeyError):
        report.unchecked.append("SQL の表と列を業務プロファイルの表に解決できないため未検査です。")
        return report
    for scope in scopes:
        _check_scope(scope, physical, keys, report)
    return report


def _check_scope(
    scope: Scope,
    physical: dict[str, set[str]],
    keys: dict[str, TableKeys],
    report: FanoutReport,
) -> None:
    select = scope.expression
    sources = scope.selected_sources
    if not isinstance(select, exp.Select) or len(sources) < 2:
        return
    aggregates = [
        agg
        for projection in [*select.selects, select.args.get("having")]
        if projection is not None
        for agg in projection.find_all(exp.Sum, exp.Avg, exp.Count)
        if agg.find_ancestor(exp.Select) is select and agg.find_ancestor(exp.Window) is None
    ]
    if not aggregates:
        return
    bound: dict[str, set[str]] = {alias: set() for alias in sources}
    outer: dict[str, set[str]] = {}
    for join in select.args.get("joins") or []:
        joined = {alias: set(columns) for alias, columns in bound.items()}
        _bind_all(_conjuncts(join.args.get("on")), joined)
        for column in join.args.get("using") or []:
            token = identifier_token(column)
            for alias in joined:
                joined[alias].add(token)
        alias = join.this.alias_or_name
        if join.side == "LEFT" and alias in joined:
            outer[alias] = joined[alias] - bound[alias]
        bound = joined
    where = select.args.get("where")
    # 外部結合した表の結合の列が NULL の行だけを残す（反結合）なら、その表は行を増やさない。
    anti = {
        term.this.table
        for term in _conjuncts(where.this if where is not None else None)
        if isinstance(term, exp.Is)
        and isinstance(term.expression, exp.Null)
        and isinstance(term.this, exp.Column)
        and identifier_token(term.this.this) in outer.get(term.this.table, set())
    }
    _bind_all(_conjuncts(where.this if where is not None else None), bound)

    def uniqueness(alias: str) -> tuple[Uniqueness, str]:
        if alias in anti:
            return "unique", alias
        source = sources[alias][1]
        if isinstance(source, Scope):
            derived = _derived_keys(source)
            if derived is None:
                return "unknown", alias
            return ("unique" if any(k <= bound[alias] for k in derived) else "not_unique"), alias
        if not isinstance(source, exp.Table):
            return "unknown", alias
        try:
            table = physical_table(source, physical)
        except ValueError:
            return "unknown", alias
        entry = keys.get(table, TableKeys())
        if any(k <= bound[alias] for k in entry.confirmed):
            return "unique", table
        if any(k <= bound[alias] for k in entry.candidate):
            return "candidate", table
        return ("not_unique" if entry.confirmed else "unknown"), table

    status = {alias: uniqueness(alias) for alias in sources}
    for agg in aggregates:
        if isinstance(agg.this, (exp.Distinct, exp.Star)):
            continue
        columns = list(agg.find_all(exp.Column))
        counted = {c.table for c in columns if c.table}
        if not counted:
            continue
        one_side = ", ".join(status[a][1] for a in sorted(counted) if a in status)
        for alias, (state, name) in status.items():
            if alias in counted:
                continue
            if state == "not_unique":
                finding = FanoutFinding(
                    aggregate=agg.sql(dialect="oracle"),
                    one_side=one_side,
                    many_side=name,
                    join_columns=tuple(sorted(bound[alias])),
                )
                if finding not in report.violations:
                    report.violations.append(finding)
            elif state == "candidate":
                report.warnings.append(
                    f"{name} は強制されていない一意制約でだけ 1 行に定まるため、"
                    f"{agg.sql(dialect='oracle')} の重複計数を確定できません。"
                )
            elif state == "unknown":
                report.unchecked.append(
                    f"{name} の一意のキーが分からないため、{agg.sql(dialect='oracle')} の"
                    "重複計数は未検査です。"
                )


def _bind_all(terms: list[exp.Expression], bound: dict[str, set[str]]) -> None:
    """条件の順に左右されないよう、結合の列が増えなくなるまで読み直す。"""

    size = -1
    while size != sum(map(len, bound.values())):
        size = sum(map(len, bound.values()))
        for term in terms:
            _bind(term, bound)


def _bind(term: exp.Expression, bound: dict[str, set[str]]) -> None:
    """等号の条件で、別の表の列か 1 つの値に結び付いた列を、その表の結合の列にする。"""

    if not isinstance(term, exp.EQ):
        return
    left, right = cast(exp.Expression, term.left), cast(exp.Expression, term.right)
    for column, other in ((left, right), (right, left)):
        if not isinstance(column, exp.Column) or column.table not in bound:
            continue
        # もう片側の式（別の表の列・関数で包んだ列・定数・bind・スカラーの部分問い合わせ）が
        # 自分の表のうち結合で定まった列だけを参照するなら、自分の列の値は 1 つに定まる。
        refs = _outer_columns(other)
        if (
            all(c.table for c in refs)
            and {identifier_token(c.this) for c in refs if c.table == column.table}
            <= bound[column.table]
        ):
            bound[column.table].add(identifier_token(column.this))


def _inside(child: exp.Expression, root: exp.Expression) -> bool:
    node: exp.Expr | None = child
    while node is not None:
        if node is root:
            return True
        node = node.parent
    return False


def _outer_columns(node: exp.Expression) -> list[exp.Column]:
    """式の列のうち、式の中の部分問い合わせ自身の表を指すものを除いた列。"""

    columns = []
    for column in node.find_all(exp.Column):
        inner = False
        select = column.find_ancestor(exp.Select)
        while select is not None and _inside(select, node):
            from_ = select.args.get("from_")
            sources = [from_.this] if from_ is not None else []
            sources += [join.this for join in select.args.get("joins") or []]
            if column.table in {source.alias_or_name for source in sources}:
                inner = True
                break
            select = select.find_ancestor(exp.Select)
        if not inner:
            columns.append(column)
    return columns
