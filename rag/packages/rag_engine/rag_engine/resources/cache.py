"""既存の関数キャッシュをアプリの資源寿命へ結び付ける。"""

from collections.abc import Callable
from functools import lru_cache, wraps
from hashlib import sha256
from typing import Protocol, cast

from rag_engine.resources.runtime import current_runtime


class _Cached[**P, T](Protocol):
    @property
    def __wrapped__(self) -> Callable[P, T]: ...
    def __call__(self, *args: P.args, **kwargs: P.kwargs) -> T: ...
    def cache_clear(self) -> None: ...
    def cache_info(self) -> tuple[int, int, int | None, int]: ...


def application_cache[**P, T](*, maxsize: int) -> Callable[[Callable[P, T]], _Cached[P, T]]:
    """SDK 呼び出しは instance pool、互換直接呼び出しは従来の LRU を使う。"""

    def decorate(function: Callable[P, T]) -> _Cached[P, T]:
        # LRU は元の呼び出し規約を保つ。引数がハッシュ可能かは従来通り LRU が確認する。
        legacy = cast(_Cached[P, T], lru_cache(maxsize=maxsize)(function))

        @wraps(function)
        def wrapped(*args: P.args, **kwargs: P.kwargs) -> T:
            runtime = current_runtime()
            if runtime is None or runtime.model_pool is None:
                return legacy(*args, **kwargs)
            signature = (args, tuple(sorted(kwargs.items())))
            key = function.__module__ + ":" + function.__name__ + ":" + sha256(repr(signature).encode()).hexdigest()
            holder: list[T] = []

            def create() -> T:
                value = function(*args, **kwargs)
                holder.append(value)
                return value

            def release() -> None:
                value = holder.pop() if holder else None
                client = getattr(value, "client", value)
                close = getattr(client, "close", None)
                if callable(close):
                    close()
                else:
                    session = getattr(getattr(client, "base_client", None), "session", None)
                    if session is not None:
                        session.close()

            return runtime.model_pool.get(key, create, signature=signature, unloader=release)

        wrapped.__dict__.update(cache_clear=legacy.cache_clear, cache_info=legacy.cache_info)
        return cast(_Cached[P, T], wrapped)

    return decorate
