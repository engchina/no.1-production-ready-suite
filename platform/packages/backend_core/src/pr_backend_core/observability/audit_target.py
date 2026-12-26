"""監査ログに残す「何に対する操作か」を、業務の処理から渡す口（#7231）。

監査ログの記録は応答の終わりに middleware（`pr_system_settings.audit_log`）が行う。対象の名前
（ユーザーのログイン ID・ナレッジベースの名前など）は業務の処理だけが知っているので、要求ごとの
入れ物を context variable に置き、処理が `set_audit_target` で書き込む。

入れ物は 1 つの object を共有する。thread pool や子の task に写るのは参照なので、そこで書いた値も
middleware から見える。要求の外（worker・CLI）では何もしない。
"""

from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class AuditTarget:
    target_id: str = ""
    target_name: str = ""
    # HTTP の status では分からない失敗（MCP のツールのエラーは HTTP 200 で返る）。
    failed: bool = False
    # 今の要求（starlette の Request）。詳しい行を書く処理が、利用者・IP・route を読む。
    request: Any = None
    # 業務の処理が詳しい行（管理 SQL など）を書いたので、要求の行を重ねない（#7232）。
    # 値はその行の結果で、成功の後に要求が失敗したら、失敗の行も残す。
    recorded: str = ""


audit_target_var: ContextVar[AuditTarget | None] = ContextVar("audit_target", default=None)


def set_audit_target(
    *, target_id: str | None = None, name: str | None = None, failed: bool | None = None
) -> None:
    """今の要求の対象を記録する（渡した項目だけを書き換える）。

    質問・回答・SQL・文書の本文は渡さない（監査ログは本文を持たない）。
    """
    target = audit_target_var.get()
    if target is None:
        return
    if target_id is not None:
        target.target_id = target_id
    if name is not None:
        target.target_name = name
    if failed is not None:
        target.failed = failed
