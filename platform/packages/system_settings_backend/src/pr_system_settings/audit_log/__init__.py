"""3 製品共通の監査ログ（アクセスログと操作ログ。#7231）。

- `records`: 1 件の形・検索の条件・Oracle とメモリの保存先・DDL。
- `writer`: 応答を待たせずに書く書き手と、保存期間を過ぎた行の削除（`AuditLog`）。
- `events`: route ごとの記録の名前（3 製品で共通の route の分。製品は自分の分を足す）。
- `middleware`: 応答の終わりに 1 要求 1 件を記録する ASGI middleware。
- `router`: 検索・CSV・画面を開いた記録の API。

質問・回答・SQL・文書の本文は記録しない。`auth` がこの package の DDL と保存先を読むため、ここでは
何も import しない（循環を作らない）。
"""
