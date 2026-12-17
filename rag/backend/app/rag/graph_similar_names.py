"""認可済みの実体名から一文字だけ異なる比較先を一例ずつ選ぶ。"""

# 文字を一つ除いた検索キーの生成量を制限し、大量の長い名前を部分集計しない。
_MAX_KEY_CHARS = 2_000_000


def similar_names(names: dict[str, str]) -> dict[str, str] | None:
    """正規化した名前が同じものは既存の重複候補に任せる。"""
    owners: dict[str, str] = {}
    for key, name in sorted(names.items()):
        if len(name) >= 3:
            owners.setdefault(name, key)
    if sum(len(name) ** 2 for name in owners) > _MAX_KEY_CHARS:
        return None

    examples: dict[str, str] = {}
    # 文字を除いた位置まで同じなら一文字の置換。完全な別の名前なら挿入・削除。
    # 各キーに最初の名前だけを保持し、候補の組を総当たりで作らない。
    masks: dict[tuple[int, str], str] = {}
    for name in sorted(owners):
        for i in range(len(name)):
            shorter = name[:i] + name[i + 1 :]
            other = masks.setdefault((i, shorter), name)
            if other != name:
                examples.setdefault(name, owners[other])
                examples.setdefault(other, owners[name])
            if shorter in owners:
                examples.setdefault(name, owners[shorter])
                examples.setdefault(shorter, owners[name])
    return {key: examples[name] for key, name in names.items() if name in examples}
