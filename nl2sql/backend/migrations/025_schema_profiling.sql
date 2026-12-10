-- DB から情報を取る共通の処理（#6355）。表・列の annotation・ビューの定義・値の採取の結果
-- （個人情報の判定・異なる値の割合・全部の値か・形式など）・列のドメインを、カタログと一緒に保存する。
-- 列を足すだけで、既存の行は消さない。次の DB 構造の再取得で全部の表を取り直して値を採るように、
-- 保存した DDL の時刻を空にする（表の行は残る）。
ALTER TABLE NL2SQL_SCHEMA_OBJECTS ADD (
    DETAIL_JSON CLOB CHECK (DETAIL_JSON IS JSON)
);
ALTER TABLE NL2SQL_SCHEMA_COLUMNS ADD (
    DETAIL_JSON CLOB CHECK (DETAIL_JSON IS JSON)
);
UPDATE NL2SQL_SCHEMA_OBJECTS SET LAST_DDL_AT = NULL;
