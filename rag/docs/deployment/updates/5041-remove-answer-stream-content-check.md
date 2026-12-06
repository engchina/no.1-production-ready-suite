# 回答streamの内容判定の廃止（#5041）

本文の反復や空白数だけを理由とした中止と専用の再送を削除した。旧設定 `RAG_LLM_RUNAWAY_DETECTION_ENABLED` と、standalone engineの `RAG_ENGINE_LLM_RUNAWAY_DETECTION` は読まない。保存済み環境ファイルに残る場合は削除できる。旧値を新しい設定へ移す互換動作は設けない。

全体の期限、無応答timeout、取消、providerの出力上限・失敗状態、型検証は維持する。DB migrationや既存の回答の書き換えは不要。repoの直下で通常の更新を行う。

```bash
sudo -n ./platform/deploy/suite-update.sh
```
