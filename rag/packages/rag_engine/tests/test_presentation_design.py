"""合成した PPTX を使い、RAG Engine が読み取る図形・接続線・本文の範囲を検証する。"""

from io import BytesIO

import pytest

from rag_engine.parsing.slide_shapes import read_presentation_shapes


def test_read_diagram_from_generated_presentation() -> None:
    """作成ツールの出力から接続方向と座標を保ち、発表者ノートを図形の本文に混ぜない。"""
    pptx = pytest.importorskip("pptx", reason="実際の PPTX の生成には python-pptx が必要")
    presentation = pptx.Presentation()
    blank = presentation.slide_layouts[6]
    presentation.slides.add_slide(blank)
    diagram = presentation.slides.add_slide(blank)
    diagram.notes_slide.notes_text_frame.text = "発表者用"
    shapes = diagram.shapes
    rectangle = pptx.enum.shapes.MSO_SHAPE.RECTANGLE
    parent = shapes.add_shape(rectangle, 100000, 100000, 400000, 200000)
    parent.text = "上段"
    child = shapes.add_shape(rectangle, 100000, 600000, 400000, 200000)
    child.text = "下段"
    connector = shapes.add_connector(pptx.enum.shapes.MSO_CONNECTOR.STRAIGHT, 300000, 300000, 300000, 600000)
    connector.begin_connect(parent, 2)
    connector.end_connect(child, 0)
    stream = BytesIO()
    presentation.save(stream)

    result = read_presentation_shapes(stream.getvalue())
    assert result.page_count == 2
    assert set(result.slides) == {2}
    slide = result.slides[2]
    assert {s.shape_id: s.text for s in slide.shapes} == {str(parent.shape_id): "上段", str(child.shape_id): "下段"}
    (line,) = slide.connectors
    assert (line.source, line.target) == (str(parent.shape_id), str(child.shape_id))
    assert line.start == (300000, 300000)
    assert line.end == (300000, 600000)
