"""Linux の同じサーバーを予熱後と負荷終了後に測る。長期間のリークの証明には使わない。"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


class ServerGroup(Protocol):
    pids: dict[str, int]
    dir: Path


@dataclass(frozen=True)
class Usage:
    pid: int
    start_ticks: int
    rss_kib: int
    descriptors: int
    sockets: int
    threads: int


@dataclass(frozen=True)
class Snapshot:
    servers: dict[str, Usage]
    temporary_files: int


def _usage(pid: int) -> Usage:
    proc = Path("/proc") / str(pid)
    # stat の第 2 欄には空白や括弧も入る。第 22 欄はプロセス開始時刻。
    start = int((proc / "stat").read_text().rsplit(")", 1)[1].split()[19])
    status = (proc / "status").read_text().splitlines()
    rss = next(int(line.split()[1]) for line in status if line.startswith("VmRSS:"))
    descriptors = sockets = 0
    for fd in (proc / "fd").iterdir():
        try:
            target = fd.readlink()
        except FileNotFoundError:
            # 一覧の取得直後に閉じた接続は残存数に含めない。
            continue
        descriptors += 1
        sockets += str(target).startswith("socket:[")
    threads = len(list((proc / "task").iterdir()))
    if not rss or not threads or not descriptors:
        raise RuntimeError("サーバーの資源を測定できません")
    return Usage(pid, start, rss, descriptors, sockets, threads)


def measure(client: ServerGroup) -> Snapshot:
    directory = client.dir / "tmp"
    if not directory.is_dir() or not client.pids:
        raise RuntimeError("検査用の一時領域またはサーバーがありません")
    servers = {name: _usage(pid) for name, pid in client.pids.items()}
    return Snapshot(servers, sum(path.is_file() for path in directory.rglob("*")))


def verify(before: Snapshot, after: Snapshot) -> None:
    if not before.servers or before.servers.keys() != after.servers.keys():
        raise AssertionError("測定対象が一致しません")
    failures: list[str] = []

    def compare(metric: str, initial: int, final: int, allowance: int) -> None:
        delta = final - initial
        print(f"{metric} 開始={initial} 終了={final} 増減={delta:+d} 許容増加={allowance}")
        if delta > allowance:
            failures.append(metric)

    # 並列処理で残るワーカー・接続とアロケーターの保持分を許す。専用の一時ファイルは残さない。
    for name, old in sorted(before.servers.items()):
        new = after.servers[name]
        if (old.pid, old.start_ticks) != (new.pid, new.start_ticks):
            raise AssertionError(f"{name} のプロセスが交代しました")
        compare(f"{name} RSS(KiB)", old.rss_kib, new.rss_kib, 64 * 1024)
        compare(f"{name} FD", old.descriptors, new.descriptors, 4)
        compare(f"{name} sockets", old.sockets, new.sockets, 2)
        compare(f"{name} threads", old.threads, new.threads, 4)
    compare("一時ファイル", before.temporary_files, after.temporary_files, 0)
    if failures:
        raise AssertionError("資源の増加が許容範囲を超えました " + ", ".join(failures))
