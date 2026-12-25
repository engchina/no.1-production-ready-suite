"""合成入力だけで外部モデルと RAG の接続を確認する。DB の構築や公開は行わない。"""

from __future__ import annotations

import asyncio
import contextlib
import io
import logging
import math
import os
import sys
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Any


async def run(report: Callable[[str], None]) -> int:
    from PIL import Image, ImageDraw, ImageFont
    from pydantic import BaseModel, ConfigDict
    from rag_parser_core.oci_enterprise_ai import sdk_retries_disabled

    from app.clients.graph_authorized import (
        AuthorizedEdge,
        AuthorizedGraph,
        AuthorizedNode,
        Evidence,
    )
    from app.clients.oci_enterprise_ai import (
        OciEnterpriseAiClient,
        config_from_settings,
    )
    from app.clients.oci_genai import OciGenAiClient
    from app.config import get_settings
    from app.rag.graph_search import item_key, search_graph
    from app.rag.wiki_compiler import compile_pages
    from app.rag.wiki_models import WikiPage, WikiUnit, fingerprint
    from app.schemas.graph_search import GraphSearchRequest

    settings = get_settings().model_copy(update={"oci_enterprise_ai_max_retries": 0})
    docs = [
        "合成地点アルファから合成地点ベータへ移動する。",
        "合成装置ガンマの色は青。",
    ]
    question = "合成地点アルファからの移動先はどこですか？"

    # 埋め込みと再順位付けは SDK の実行直前で合計 4 回に制限する。
    # 生成 API は各検査 1 回。引数調整後の再送など実際の通信回数とは異なる。
    remaining = 4

    async def limited(call: Callable[[], Any]) -> Any:
        nonlocal remaining
        if remaining <= 0:
            raise ValueError("呼び出しの上限")
        remaining -= 1
        return await asyncio.to_thread(call)

    genai = OciGenAiClient(settings, sdk_call_runner=limited)

    async def embedding() -> bool:
        (vector,) = await genai.embed([docs[0]])
        return (
            len(vector) == settings.oci_genai_embedding_dim and 0 < math.hypot(*vector) < math.inf
        )

    async def rerank() -> bool:
        rows = await genai.rerank(question, docs[::-1], 2)
        return [i for i, _ in rows] == [1, 0] and rows[0][1] > rows[1][1]

    async def ocr() -> bool:
        image = Image.new("RGB", (520, 140), "white")
        ImageDraw.Draw(image).text(
            (24, 15), "721436", fill="black", font=ImageFont.load_default(size=90)
        )
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        text = await OciEnterpriseAiClient(settings).generate_from_image(
            buf.getvalue(),
            "## Step 1: 画像の数字を左から順に読む。\n## Step 2: 数字だけを返す。",
            mime_type="image/png",
        )
        return text.strip() == "721436"

    async def wiki() -> bool:
        unit = WikiUnit(
            unit_id="U1",
            document_id="d",
            chunk_set_id="v",
            source_chunk_ids=["c"],
            section_id="s",
            section_path=["移動"],
            title="移動",
            text=docs[0],
            source_hash=fingerprint(docs[0]),
        )
        saved: list[WikiPage] = []

        async def authorize() -> None:
            # 入力はこのプロセス内で作った合成文書だけ。
            return None

        async def save(pages: Sequence[WikiPage]) -> None:
            saved.extend(pages)

        pages = await compile_pages(
            [unit],
            model=OciEnterpriseAiClient(settings),
            max_input_chars=2048,
            batch_size=1,
            authorize=authorize,
            checkpoint=save,
        )
        return (
            len(pages) == 1
            and pages == saved
            and pages[0].unit == unit
            and bool(pages[0].navigation.context.strip())
        )

    class Relation(BaseModel):
        model_config = ConfigDict(extra="forbid")
        origin: str
        destination: str

    async def graph() -> bool:
        raw = await OciEnterpriseAiClient(settings).generate(
            "",
            docs[0],
            system_prompt="## Step 1: 原文から移動元と移動先の地点名を省略せずに読み取る。\n"
            "## Step 2: 移動元を origin、移動先を destination に入れ、JSON で返す。",
            response_schema=Relation.model_json_schema(),
            response_schema_name="relation",
        )
        pair = Relation.model_validate_json(raw)
        if (pair.origin, pair.destination) != ("合成地点アルファ", "合成地点ベータ"):
            return False
        refs = (Evidence("d", "v", "c", docs[0], (), 1, 1),)
        nodes = tuple(
            AuthorizedNode("a", "A", "v", i, None, None, refs, title, "primary")
            for i, title in enumerate((pair.origin, pair.destination), 1)
        )
        edge = AuthorizedEdge("a", "A", "v", 1, None, None, refs, 1, 2)
        result = search_graph(
            AuthorizedGraph(nodes, (edge,), False),
            GraphSearchRequest(question=question),
            found=[item_key("a", "v", "n", i) for i in (1, 2)],
        )
        (link,) = result.edges
        (ref,) = result.evidence
        labels = {node.id: node.label for node in result.nodes}
        return (
            labels[link.source] == pair.origin
            and labels[link.target] == pair.destination
            and link.evidence_ids == [ref.id]
            and ref.text == docs[0]
        )

    class Answer(BaseModel):
        model_config = ConfigDict(extra="forbid")
        destination: str
        source: int

    async def citations() -> bool:
        raw = await OciEnterpriseAiClient(settings).generate(
            question,
            f"[1] {docs[1]}\n[2] {docs[0]}",
            system_prompt="## Step 1: 質問に答える原文を番号付きの候補から選ぶ。\n"
            "## Step 2: 地点名を省略せず destination に、原文の番号を source に入れ、JSON で返す。",
            response_schema=Answer.model_json_schema(),
            response_schema_name="answer",
        )
        answer = Answer.model_validate_json(raw)
        return (
            answer.source == 2
            and answer.destination == "合成地点ベータ"
            and answer.destination in docs[0]
        )

    statuses: set[str] = set()
    checks: dict[str, Callable[[], Awaitable[bool]]] = {
        "embedding": embedding,
        "rerank": rerank,
        "vision_ocr": ocr,
        "wiki": wiki,
        "graph_search": graph,
        "citations": citations,
    }
    for name, check in checks.items():
        status = "skip"
        try:
            if name in ("embedding", "rerank"):
                ready = (
                    bool(settings.oci_compartment_id)
                    and Path(settings.oci_config_file).expanduser().is_file()
                )
            else:
                config = config_from_settings(settings)
                ready = bool(
                    (
                        config.for_vision() if name == "vision_ocr" else config
                    ).oci_enterprise_ai_api_key
                )
            if ready:
                with sdk_retries_disabled():
                    status = "pass" if await asyncio.wait_for(check(), 100) else "fail"
        except Exception:
            status = "fail"
        report(f"rag.{name} {status}")
        statuses.add(status)
    return 1 if "fail" in statuses else 2 if "skip" in statuses else 0


def main() -> int:
    if os.getenv("SUITE_LIVE_SYNTHETIC") != "1":
        print("rag skip")
        return 2
    output = sys.stdout
    logging.disable(logging.CRITICAL)
    with (
        open(os.devnull, "w") as sink,
        contextlib.redirect_stdout(sink),
        contextlib.redirect_stderr(sink),
    ):
        try:
            return asyncio.run(run(lambda msg: print(msg, file=output, flush=True)))
        except Exception:
            print("rag fail", file=output)
            return 1


if __name__ == "__main__":
    raise SystemExit(main())
