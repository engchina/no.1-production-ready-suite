"""名前・説明に使えない文字の検査（#7988）。"""

from __future__ import annotations

import pytest
from pydantic import BaseModel, Field, ValidationError, field_validator

from pr_backend_core.api.validation import validation_error_messages
from pr_backend_core.input_text import (
    NAME_CHARS_MESSAGE,
    TEXT_CHARS_MESSAGE,
    check_name_chars,
    check_text_chars,
)

# 家族の絵文字（ZWJ）・異体字セレクタ・旗の絵文字（タグの文字）・全角の空白・外字。
USABLE = "研究 開発\u3000部👨\u200d👩\u200d👧❤\ufe0f🏴\U000e0067\U000e0062\U000e007f\ue000ｶﾞ・ABC"


@pytest.mark.parametrize("char", ["\x00", "\x07", "\x7f", "\ud83d", "\udc00", "\ufffe"])
def test_control_and_broken_chars_are_rejected_in_both(char: str) -> None:
    with pytest.raises(ValueError, match=NAME_CHARS_MESSAGE.split("（")[0]):
        check_name_chars(f"名前{char}A")
    with pytest.raises(ValueError, match=TEXT_CHARS_MESSAGE.split("（")[0]):
        check_text_chars(f"説明{char}A")


@pytest.mark.parametrize(
    "char", ["\n", "\r", "\t", "\u2028", "\u200b", "\u200e", "\u202e", "\u2066", "\u2060", "\ufeff"]
)
def test_line_breaks_and_invisible_chars_are_rejected_only_in_names(char: str) -> None:
    with pytest.raises(ValueError, match=NAME_CHARS_MESSAGE.split("（")[0]):
        check_name_chars(f"名前{char}A")
    assert check_text_chars(f"説明{char}A") == f"説明{char}A"


def test_visible_text_and_other_types_pass_through() -> None:
    assert check_name_chars(USABLE) == USABLE
    assert check_text_chars(USABLE) == USABLE
    assert check_name_chars(None) is None


def test_broken_char_message_is_japanese_with_and_without_the_check() -> None:
    class Payload(BaseModel):
        name: str = Field(min_length=1, max_length=10)
        other: str = Field(default="", max_length=10)

        _name_chars = field_validator("name", mode="before")(check_name_chars)

    with pytest.raises(ValidationError) as raised:
        Payload(name="A\ud83d", other="B\ud83d")
    assert validation_error_messages(raised.value.errors()) == [
        NAME_CHARS_MESSAGE,
        "other: 使えない文字が含まれています。入力し直してください。",
    ]
