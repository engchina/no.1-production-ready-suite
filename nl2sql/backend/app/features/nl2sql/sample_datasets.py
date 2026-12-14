"""業務別サンプルの固定レジストリ。SQL のパスや対象名は入力から組み立てない。

対象のオブジェクトと列は、各サンプルの `sample_data/<directory>/manifest.json`（開発の ADB に入れた
サンプルの目録から作った一覧）を正本にする。サンプル由来かどうかの判定と、ローカルの決定論ランタイムの
目録は manifest から作り、DDL を解析しない（#6456）。
"""

import json
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from typing import Any

from .models import SampleDataset

# サンプルデータの取り込み・削除は、他の管理 SQL 操作と同じ確認語で実行する。
SAMPLE_DATA_CONFIRMATION = "ADMIN_EXECUTE"
SAMPLE_DATA_ROOT = Path(__file__).with_name("sample_data")


@dataclass(frozen=True)
class SampleDatasetDefinition:
    directory: str

    @cached_property
    def manifest(self) -> list[dict[str, Any]]:
        """作成の順（表 → view）のオブジェクトの一覧。"""
        path = SAMPLE_DATA_ROOT / self.directory / "manifest.json"
        objects: list[dict[str, Any]] = json.loads(path.read_text(encoding="utf-8"))["objects"]
        return objects

    @property
    def tables(self) -> tuple[str, ...]:
        return tuple(item["name"] for item in self.manifest if item["kind"] != "view")

    @property
    def views(self) -> tuple[str, ...]:
        return tuple(item["name"] for item in self.manifest if item["kind"] == "view")

    @property
    def objects(self) -> tuple[str, ...]:
        return self.tables + self.views

    @cached_property
    def domains(self) -> dict[str, str]:
        """サンプルが作る DOMAIN（名前 → 型）。同名で型の違う DOMAIN は利用者のものとみなす。"""
        path = SAMPLE_DATA_ROOT / self.directory / "manifest.json"
        items = json.loads(path.read_text(encoding="utf-8")).get("domains", [])
        return {item["name"]: item["type"] for item in items}

    @property
    def signatures(self) -> dict[str, tuple[bool, frozenset[str]]]:
        """名前 → (view か, 列名の集合)。現在のスキーマの同名のオブジェクトと照らす。"""
        return {
            item["name"]: (
                item["kind"] == "view",
                frozenset(column["name"] for column in item["columns"]),
            )
            for item in self.manifest
        }


SAMPLE_DATASETS = {
    SampleDataset.HR: SampleDatasetDefinition(directory="sql_assist_sample"),
    SampleDataset.SALES: SampleDatasetDefinition(directory="sales"),
    SampleDataset.INQUIRIES: SampleDatasetDefinition(directory="inquiries"),
}
