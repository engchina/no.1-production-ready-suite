"""配備時のモデル照合で、ダウンロード前に読む YOLOX の遅延引数。"""

from typing import TypedDict

class _ModelPath:
    info: tuple[tuple[str, str], dict[str, object]]

class _ModelArguments(TypedDict):
    model_path: _ModelPath

class _LazyModel:
    _raw_dict: _ModelArguments

MODEL_TYPES: dict[str, _LazyModel]
