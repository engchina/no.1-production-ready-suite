"""text search tokenizer の挙動を保護するテスト。

分割は 1 つ（Sudachi の C / A を主に、文字種の区切りと漢字の部分語・送り仮名を除いた形を補う。#588）。
Sudachi が無い環境は ``_sudachi_available`` を False にして再現する。
"""

import unittest
from collections.abc import Mapping, Sequence
from types import SimpleNamespace
from typing import Never
from unittest.mock import patch

import pytest

from rag_engine.retrieval.text_search_tokenizer import (
    DEFAULT_TEXT_SEARCH_MAX_QUERY_CHARS,
    TEXT_SEARCH_TOKENIZER_HYBRID,
    TEXT_SEARCH_TOKENIZER_SCRIPT_ONLY,
    TextSearchTokenizationResult,
    TextSearchTokenizerConfig,
    _sudachi_available,
    _token_forms,
    build_oracle_text_query,
    build_oracle_text_query_with_trace,
    escape_oracle_text_term,
    normalize_text_search_index_text,
    normalize_text_search_text,
    oracle_text_query_for_question,
    tokenize_text_search_query,
    tokenize_text_search_query_with_trace,
    tokenizer_fingerprint,
)

_AVAILABLE = "rag_engine.retrieval.text_search_tokenizer._sudachi_available"


def _weighted(
    query: str, *, domain_keywords: Sequence[str] | None = None, latin_stemmer: str = "none"
) -> tuple[dict[str, float], TextSearchTokenizationResult]:
    result = tokenize_text_search_query_with_trace(
        query,
        domain_keywords=domain_keywords,
        config=TextSearchTokenizerConfig(latin_stemmer=latin_stemmer),
    )
    return dict(zip(result.tokens, result.weights, strict=False)), result


class TextSearchTokenizerTests(unittest.TestCase):
    def test_normalize_text_unifies_width_space_and_dash_variants(self) -> None:
        self.assertEqual(normalize_text_search_text("ＯＲＡ−０１５５５　再起動"), "ora-01555 再起動")

    def test_index_text_uses_same_characters_as_question_terms(self) -> None:
        # 索引の側も質問の側と同じ文字の形にする（#1336）。WORLD_LEXER が同一視しない互換文字を含む。
        for raw in ("手順①", "第Ⅴ章", "㈱サンプル", "５㌔", "２５℃", "１～３", "Ａ－１２３"):
            self.assertEqual(normalize_text_search_index_text(raw), normalize_text_search_text(raw), raw)
        self.assertEqual(normalize_text_search_index_text("手順①"), "手順1")
        self.assertEqual(normalize_text_search_index_text("㈱サンプル"), "(株)サンプル")

    def test_index_text_keeps_line_breaks_and_casefolds(self) -> None:
        # 語の区切りは Oracle Text の lexer が行うため、改行・タブは残す。大文字小文字は質問と同じ casefold にする（#5117）。
        self.assertEqual(
            normalize_text_search_index_text("規程.pdf > 申請\nＶＰＮ\t接続\x00"),
            "規程.pdf > 申請\nvpn\t接続 ",
        )
        self.assertEqual(normalize_text_search_index_text(None), "")

    def test_index_text_and_question_use_the_same_casefold(self) -> None:
        # Oracle Text の大文字の変換は 1 字の対応で casefold と違う字がある（ß・ẞ・İ・Ÿ など）。両方の側で casefold する（#5117）。
        for raw, folded in (("Straße", "strasse"), ("STRAẞE", "strasse"), ("STRASSE", "strasse"), ("ŸVES", "ÿves"), ("İZMİR", "i̇zmi̇r")):
            self.assertEqual(normalize_text_search_index_text(raw), folded, raw)
            self.assertEqual(normalize_text_search_text(raw), folded, raw)

    def test_invisible_characters_are_folded_the_same_on_both_sides(self) -> None:
        # C1 制御文字は空白、書式文字（Cf）は除く（#5118）。質問と索引で同じ規則。
        for raw, folded in (
            ("abc\x85def", "abc def"),
            ("abc\x80\x9fdef", "abc def"),
            ("ab\xadcd", "abcd"),
            ("ab\u200bcd", "abcd"),
            ("ab\u200c\u200d\u2060cd", "abcd"),
            ("ab\ufeffcd", "abcd"),
            ("ab\x01\u200b\x02cd", "ab cd"),
        ):
            self.assertEqual(normalize_text_search_index_text(raw), folded, repr(raw))
            self.assertEqual(normalize_text_search_text(raw), folded, repr(raw))

    def test_oracle_text_query_escapes_reserved_characters_with_braces(self) -> None:
        self.assertEqual(escape_oracle_text_term("ORA-01555"), "{ora-01555}")
        self.assertEqual(escape_oracle_text_term("50%"), "{50%}")
        self.assertEqual(build_oracle_text_query(["ora-01555", "契約区分"]), "{ora-01555} ACCUM {契約区分}")

    def test_oracle_text_query_joins_terms_with_accum_and_weights(self) -> None:
        query = build_oracle_text_query(["契約区分", "契約", "取消", "年"], weights=[2.0, 1.0, 0.5, 0.5])

        self.assertEqual(query, "{契約区分}*2 ACCUM {契約} ACCUM {取消}*0.5 ACCUM {年}*0.5")

    def test_oracle_text_query_clamps_weights_to_oracle_text_range(self) -> None:
        self.assertEqual(build_oracle_text_query(["a1", "b2"], weights=[50.0, 0.01]), "{a1}*10 ACCUM {b2}*0.1")

    def test_oracle_text_query_respects_length_limit_including_weights(self) -> None:
        terms = [f"語{index:04d}" for index in range(2000)]
        query = build_oracle_text_query(terms, weights=[0.5] * len(terms))

        self.assertLessEqual(len(query), DEFAULT_TEXT_SEARCH_MAX_QUERY_CHARS)
        self.assertTrue(query.endswith("*0.5"))
        self.assertLessEqual(len(build_oracle_text_query(terms, max_chars=40)), 40)

    def test_character_limit_skips_long_term_and_retains_following_short_terms(self) -> None:
        plan = build_oracle_text_query_with_trace(["x" * 80, "id-12", "5"], max_chars=24)
        self.assertEqual(plan.tokens, ("id-12", "5"))
        self.assertEqual(plan.omitted_tokens, ("x" * 80,))
        self.assertEqual(plan.query, "{id-12} ACCUM {5}")
        self.assertLessEqual(len(plan.query), 24)

    def test_fingerprint_is_stable_for_same_config(self) -> None:
        config = TextSearchTokenizerConfig(latin_stemmer="none")

        self.assertEqual(tokenizer_fingerprint(config), tokenizer_fingerprint(config))

    def test_fingerprint_changes_when_sudachi_becomes_unavailable(self) -> None:
        config = TextSearchTokenizerConfig(latin_stemmer="none")
        with patch(_AVAILABLE, return_value=True):
            with_sudachi = tokenizer_fingerprint(config)
        with patch(_AVAILABLE, return_value=False):
            without_sudachi = tokenizer_fingerprint(config)

        self.assertNotEqual(with_sudachi, without_sudachi)


class ScriptOnlyFallbackTests(unittest.TestCase):
    """Sudachi（辞書）が使えない環境では、自動で文字種の区切りだけにする。"""

    def setUp(self) -> None:
        patcher = patch(_AVAILABLE, return_value=False)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_script_runs_become_primary_terms_and_compound_parts_are_light(self) -> None:
        weights, result = _weighted(
            "AND ORA-01555が発生。契約区分とindexesを確認してください",
            domain_keywords=["契約区分"],
            latin_stemmer="light",
        )

        self.assertEqual(result.tokenizer, TEXT_SEARCH_TOKENIZER_SCRIPT_ONLY)
        self.assertEqual(result.tokens[:2], ("契約区分", "契約"))
        self.assertEqual(weights["契約区分"], 1.0)  # ドメインキーワードは 1 語として優先し、重みは主の語と同じ（#5157）
        self.assertEqual(weights["ora-01555"], 1.0)
        self.assertEqual(weights["ora"], 0.5)  # 型番の部分は補う語
        self.assertEqual(weights["発生"], 1.0)
        self.assertIn("index", weights)  # 英語の語幹
        self.assertNotIn("and", weights)
        self.assertNotIn("確認してください", weights)

    def test_letters_other_than_kanji_and_kana_become_one_term(self) -> None:
        # Sudachi が補助記号にする文字種の語も、Oracle Text が索引する 1 語として拾う（#5119）。
        for word in ("ტექსტი", "հայերեն", "ἀρχή", "ɓɓɓ"):
            weights, _ = _weighted(f"語 {word}")
            self.assertEqual(weights.get(word), 1.0, word)
        # ASCII だけの語は英数字の区切りのまま（重ねて別の語を作らない）。
        weights, _ = _weighted("abc_def")
        self.assertEqual(weights, {"abc_def": 1.0})

    def test_hiragana_is_a_separator_without_sudachi(self) -> None:
        weights, _ = _weighted("注文を取り消したい")

        self.assertEqual(weights, {"注文": 1.0})

    def test_unknown_proper_noun_keeps_the_whole_kanji_run(self) -> None:
        weights, _ = _weighted("楽々精算の申請期限")

        self.assertEqual(weights["楽々精算"], 1.0)
        self.assertEqual(weights["楽々"], 0.5)
        self.assertEqual(weights["精算"], 0.5)

    def test_truncation_ranks_specific_terms_before_generic_early_terms(self) -> None:
        terms = tokenize_text_search_query(
            "表示 確認 画面 情報 倉庫マスタ登録 伝票様式設定 拠点倉庫名",
            max_tokens=4,
        )

        self.assertEqual(terms, ["伝票様式設定", "拠点倉庫名", "マスタ", "倉庫"])
        self.assertNotIn("確認", terms)

    def test_keywords_keep_priority_with_primary_weight(self) -> None:
        # ドメインキーワード・用語集の語は上限で落ちにくい優先を保ち、重みは主の語と同じ 1 にする（#2163・#5157）。
        question = "表示 確認 画面 情報 倉庫マスタ登録 伝票様式設定 拠点倉庫名 合成別名"
        result = tokenize_text_search_query_with_trace(question, domain_keywords=["拠点倉庫名", "合成別名"], max_tokens=2)

        self.assertEqual(dict(zip(result.tokens, result.weights, strict=True)), {"拠点倉庫名": 1.0, "合成別名": 1.0})
        self.assertEqual(result.oracle_text_query, "{拠点倉庫名} ACCUM {合成別名}")
        # 優先が無ければ上限で落ちる入力であることも確かめる。
        without = tokenize_text_search_query_with_trace(question, domain_keywords=["拠点倉庫名"], max_tokens=2)
        self.assertNotIn("合成別名", without.tokens)

    def test_tokenization_trace_exposes_truncated_candidates(self) -> None:
        result = tokenize_text_search_query_with_trace(
            "表示 確認 画面 情報 倉庫マスタ登録 伝票様式設定 拠点倉庫名",
            max_tokens=3,
        )

        self.assertEqual(result.tokens, ("伝票様式設定", "拠点倉庫名", "マスタ"))
        self.assertEqual(len(result.weights), 3)
        self.assertTrue(result.truncated)
        self.assertEqual(result.candidate_count, 13)
        self.assertEqual(result.truncated_count, 10)
        self.assertIn("表示", result.truncated_tokens)

    def test_explicit_codes_versions_and_numeric_conditions_survive_keyword_overflow(self) -> None:
        keywords = [f"候補語{letter}" for letter in "abcdefghijkl"]
        result = tokenize_text_search_query_with_trace(
            " ".join((*keywords, "ID-789 v2.3 2026/10/27 50以上")),
            domain_keywords=keywords,
            max_tokens=4,
        )
        self.assertEqual(set(result.tokens), {"id-789", "v2.3", "2026/10/27", "50"})
        self.assertEqual(set(result.protected_tokens), set(result.tokens))
        self.assertEqual(result.omitted_protected_tokens, ())
        self.assertNotIn("789", result.protected_tokens)
        self.assertNotIn("2", result.protected_tokens)
        self.assertEqual(result.oracle_text_query, build_oracle_text_query(result.tokens, weights=result.weights))

    def test_overflow_reports_unsearched_explicit_terms_without_claiming_coverage(self) -> None:
        result = tokenize_text_search_query_with_trace("ID-123 ID-456 ID-789", max_tokens=2)
        self.assertEqual(len(result.tokens), 2)
        self.assertEqual(len(result.omitted_protected_tokens), 1)
        self.assertTrue(result.truncated)
        self.assertEqual(set(result.protected_tokens), set(result.tokens) | set(result.omitted_protected_tokens))

    def test_trace_matches_actual_query_after_character_limit(self) -> None:
        result = tokenize_text_search_query_with_trace("ID-123 v2.3 50", max_query_chars=14)
        self.assertLessEqual(len(result.oracle_text_query), 14)
        self.assertTrue(result.character_limit_tokens)
        self.assertTrue(result.omitted_protected_tokens)
        self.assertTrue(all(escape_oracle_text_term(term) in result.oracle_text_query for term in result.tokens))
        self.assertEqual(result.oracle_text_query, oracle_text_query_for_question("ID-123 v2.3 50", max_chars=14))

    def test_sudachi_failure_during_tokenization_falls_back_to_script_runs(self) -> None:
        with (
            patch(_AVAILABLE, return_value=True),
            patch("rag_engine.retrieval.text_search_tokenizer._sudachi_tokens", side_effect=RuntimeError("broken")),
            self.assertLogs("rag_engine.retrieval.text_search_tokenizer", level="WARNING"),
        ):
            terms = tokenize_text_search_query("契約区分 ORA-01555", config=TextSearchTokenizerConfig(latin_stemmer="none"))

        self.assertEqual(terms, ["ora-01555", "契約区分", "契約", "区分", "ora", "01555"])


class FakeSudachiTests(unittest.TestCase):
    """辞書に依存しない形で、Sudachi の C / A の扱いを確かめる。"""

    def _tokenize(
        self, text: str, mapping: Mapping[str, Sequence[SimpleNamespace]], stopwords: frozenset[str] = frozenset()
    ) -> tuple[dict[str, float], TextSearchTokenizationResult]:
        tokenizer = _FakeSudachiTokenizer(mapping)
        # 語ごとの結果の再利用は実の tokenizer を前提にするので、偽の辞書の結果を残さない。
        _token_forms.cache_clear()
        self.addCleanup(_token_forms.cache_clear)
        with (
            patch(_AVAILABLE, return_value=True),
            patch("rag_engine.retrieval.text_search_tokenizer._get_sudachi_tokenizer", return_value=tokenizer),
            patch("rag_engine.retrieval.text_search_tokenizer._sudachi_split_mode", side_effect=lambda mode: mode),
            patch("rag_engine.retrieval.text_search_tokenizer._sudachi_stopwords", return_value=stopwords),
        ):
            return _weighted(text)

    def test_sudachi_path_filters_pos_and_adds_multi_granularity_tokens(self) -> None:
        weights, result = self._tokenize(
            "東京都知事選挙についてのこと",
            {
                "東京都知事選挙": [
                    _morpheme(
                        "東京都知事選挙",
                        "東京都知事選挙",
                        ("名詞", "普通名詞"),
                        subs=[
                            _morpheme("東京", "東京", ("名詞", "普通名詞")),
                            _morpheme("知事", "知事", ("名詞", "普通名詞")),
                            _morpheme("選挙", "選挙", ("名詞", "普通名詞")),
                        ],
                    )
                ],
                "について": [
                    _morpheme("に", "に", ("助詞", "*")),
                    _morpheme("つい", "つく", ("動詞", "非自立可能")),
                    _morpheme("て", "て", ("助詞", "*")),
                ],
                "こと": [_morpheme("こと", "事", ("名詞", "普通名詞"))],
            },
            stopwords=frozenset({"こと", "事"}),
        )

        self.assertEqual(result.tokenizer, TEXT_SEARCH_TOKENIZER_HYBRID)
        # C と A は主の語（重み 1）。文字種の区切りの語（漢字の連続・先頭 2 字・末尾 2 字）は
        # Sudachi の語と重なるので、主の重みのまま増えない。
        self.assertEqual(weights, {"東京都知事選挙": 1.0, "東京": 1.0, "知事": 1.0, "選挙": 1.0})

    def test_sudachi_path_keeps_surface_form_for_oracle_text_raw_index(self) -> None:
        weights, _ = self._tokenize(
            "サーバの再起動",
            {
                "サーバ": [_morpheme("サーバ", "サーバー", ("名詞", "普通名詞"))],
                "再起動": [_morpheme("再起動", "再起動", ("名詞", "普通名詞"))],
            },
        )

        self.assertEqual(list(weights)[:3], ["サーバー", "サーバ", "再起動"])
        self.assertEqual(weights["再起"], 0.5)

    def test_okurigana_free_form_is_added_as_light_term(self) -> None:
        weights, _ = self._tokenize(
            "取り消し",
            {"取り消し": [_morpheme("取り消し", "取り消し", ("名詞", "普通名詞"))]},
        )

        self.assertEqual(weights, {"取り消し": 1.0, "取消": 0.5})


class RealSudachiTests(unittest.TestCase):
    """Sudachi の辞書（CI は sudachidict_full）で、日本語の書き分けに届くかを確かめる。"""

    def setUp(self) -> None:
        if not _sudachi_available(TextSearchTokenizerConfig()):
            self.skipTest("Sudachi の辞書が入っていない")

    def test_okurigana_variants_reach_both_written_forms(self) -> None:
        weights, result = _weighted("見積りの有効期限はいつまでですか")

        self.assertEqual(result.tokenizer, TEXT_SEARCH_TOKENIZER_HYBRID)
        self.assertEqual(weights["見積もり"], 1.0)  # 正規化形
        self.assertEqual(weights["見積り"], 1.0)  # 表層形
        self.assertEqual(weights["見積"], 0.5)  # 送り仮名を除いた形
        self.assertEqual(weights["有効期限"], 1.0)

    def test_inflected_verb_reaches_noun_without_okurigana(self) -> None:
        weights, _ = _weighted("注文を取り消したい")

        self.assertEqual(weights["注文"], 1.0)
        self.assertEqual(weights["取り消す"], 1.0)
        self.assertEqual(weights["取消"], 0.5)
        self.assertNotIn("たい", weights)

    def test_unknown_proper_noun_is_supplemented_by_kanji_run(self) -> None:
        weights, _ = _weighted("楽々精算にログインできない")

        self.assertEqual(weights["楽々"], 1.0)
        self.assertEqual(weights["精算"], 1.0)
        self.assertEqual(weights["楽々精算"], 0.5)
        self.assertEqual(weights["ログイン"], 1.0)

    def test_model_numbers_and_alphanumerics_are_kept(self) -> None:
        weights, _ = _weighted("ABC-1234とX200のVPN設定")

        for term in ("abc-1234", "abc", "1234", "x200", "vpn", "設定"):
            self.assertIn(term, weights)
        self.assertEqual(weights["x"], 0.5)  # 1 字の語は軽くする

    def test_domain_keyword_is_one_prioritized_term(self) -> None:
        query = oracle_text_query_for_question("出荷基準年月を修正したい", domain_keywords=["出荷基準年月"])

        self.assertTrue(query.startswith("{出荷基準年月} ACCUM {出荷} ACCUM {基準}"))
        self.assertIn("{年月}*0.5", query)
        self.assertIn("{修正}", query)
        self.assertNotIn(" OR ", query)


def _morpheme(surface: str, normalized: str, pos: tuple[str, ...], subs: Sequence[SimpleNamespace] | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        surface=lambda: surface,
        normalized_form=lambda: normalized,
        part_of_speech=lambda: pos,
        split=lambda mode: list(subs or []),
    )


class _FakeSudachiTokenizer:
    def __init__(self, mapping: Mapping[str, Sequence[SimpleNamespace]]) -> None:
        self._mapping = mapping

    def tokenize(self, text: str, mode: object) -> list[SimpleNamespace]:
        result: list[SimpleNamespace] = []
        remaining = text
        while remaining:
            matched = False
            for key, morphemes in self._mapping.items():
                if remaining.startswith(key):
                    result.extend(morphemes)
                    remaining = remaining[len(key) :]
                    matched = True
                    break
            if matched:
                continue
            char = remaining[0]
            remaining = remaining[1:]
            if char.isspace() or char in "の":
                continue
            result.append(_morpheme(char, char, ("名詞", "普通名詞")))
        return result


if __name__ == "__main__":
    unittest.main()


def test_input_tokenization_failure_records_actual_script_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    import rag_engine.retrieval.text_search_tokenizer as module

    monkeypatch.setattr(module, "_sudachi_available", lambda config: True)
    monkeypatch.setattr(module, "_sudachi_stopwords", lambda *args: frozenset())

    def fail(*args: object) -> Never:
        raise RuntimeError("synthetic-private-content")

    monkeypatch.setattr(module, "_sudachi_tokens", fail)
    result = module.tokenize_text_search_query_with_trace("合成の項目 ABC")
    assert result.tokenizer == module.TEXT_SEARCH_TOKENIZER_SCRIPT_ONLY
    assert result.fallback_reason == "RuntimeError"
    assert result.tokens
    assert result.oracle_text_query
    assert "synthetic-private-content" not in str(result)


def test_same_tokens_are_not_normalized_again(monkeypatch: pytest.MonkeyPatch) -> None:
    """同じ語の 2 回目からは語の正規化をしない（時間ではなく呼び出しの回数で確かめる。#4679）。"""
    from rag_engine.retrieval import text_search_tokenizer as module

    text = "申請の期限を確認する。alpha beta の手順を更新する。\n"
    module.content_term_set("準備")
    module._token_forms.cache_clear()
    calls = []
    original = module._normalize_term

    def record(term: str) -> str:
        calls.append(term)
        return original(term)

    monkeypatch.setattr(module, "_normalize_term", record)

    once = module.content_term_set(text)
    first_calls = len(calls)
    assert first_calls > 0
    # 同じ本文をもう一度分割しても、語の正規化は増えない。
    assert module.content_term_set(text) == once
    assert len(calls) == first_calls

    # 同じ語が本文の中で繰り返されても、呼び出しは語の種類の数で止まる。
    module._token_forms.cache_clear()
    calls.clear()
    assert module.content_term_set(text * 50) == once
    assert len(calls) == first_calls


def test_token_results_do_not_leak_between_language_packs() -> None:
    """語ごとの結果の再利用は言語資源の語彙ごとに分ける（#4679）。"""
    from rag_parser_core.language import bind_pack, builtin_pack, resolve

    from rag_engine.retrieval.text_search_tokenizer import content_term_set

    custom = resolve(builtin_pack(), {"search_terms": {"excluded_terms": ["確認"]}})
    text = "確認する"
    assert "確認" in content_term_set(text)
    with bind_pack(custom):
        assert "確認" not in content_term_set(text)
    assert "確認" in content_term_set(text)
