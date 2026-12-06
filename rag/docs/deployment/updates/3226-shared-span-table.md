# 既存環境の更新手順（#3226 処理の経過を共通の span の表に書く）

処理の経過（チャット・RAG 検索・実行の詳細）の span を、3 製品共通の span の表（`PLATFORM_TRACE_SPANS`）に書いて読む
ようにした。表はシステムテーブルの初期化が作る（共通の DDL。**共用の ADB に作る前に利用者の確認が要る**）。

1. システムテーブルを更新する（`system_schema_cli initialize`。新しい表と索引だけで、データを消さない）。更新するまで、
   span の書き込みは失敗してログ（`trace_span_write_failed`）に出し、処理の経過は空になる（回答・検索は止まらない）。
2. backend と frontend を同時に更新して再起動する（回答の配信の SSE の `chat_progress` と、段階の polling / SSE
   （`.../messages/{回答の id}/progress[/stream]`）を外した。画面は記録ごとの trace の API を読み直す）。
3. 更新の前に保存した回答・実行の処理の経過（段のイベントの一覧）は読まない。その記録は「古い形式の記録のため、処理の
   経過を表示できません。」を出す（回答・引用は変わらない）。
4. 保存期限は共通の `PLATFORM_TRACE_RETENTION_DAYS`（既定 0 = 無期限。量の目安は `platform/.env.example`）。
