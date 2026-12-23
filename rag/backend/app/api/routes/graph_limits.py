"""「Graph の構築」の設定の権限で管理する Graph の抽出の方針。確認だけではモデルを呼ばない。"""

from fastapi import APIRouter, HTTPException

from app.clients.graph_job_store import BuildConflict
from app.clients.graph_limits import RegionNotSelectable, status
from app.clients.oracle import OracleClient
from app.schemas.common import ApiResponse
from app.schemas.graph_limits import PolicyStatus, PolicyUpdate

router = APIRouter()


@router.get("/graph-policy")
async def read_graph_policy() -> ApiResponse[PolicyStatus]:
    return ApiResponse(data=await OracleClient()._run_transaction(status))


@router.patch("/graph-policy")
async def write_graph_policy(change: PolicyUpdate) -> ApiResponse[PolicyStatus]:
    try:
        result = await OracleClient()._run_transaction(lambda conn: status(conn, change))
    except BuildConflict as exc:
        raise HTTPException(409, "最新の Graph 設定を読み直してください。") from exc
    except RegionNotSelectable as exc:
        raise HTTPException(
            422,
            "抽出先のリージョンは ap-osaka-1 または us-chicago-1 を選び直してください。"
            "設定は変更していません。",
        ) from exc
    return ApiResponse(data=result)
