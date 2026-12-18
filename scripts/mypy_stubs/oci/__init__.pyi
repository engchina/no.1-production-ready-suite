from types import ModuleType

class _CircuitBreaker:
    class NoCircuitBreakerStrategy: ...

class _GenerativeAI:
    models: ModuleType
    class GenerativeAiInferenceClient:
        def __init__(
            self,
            config: dict[str, object],
            *,
            service_endpoint: str,
            timeout: tuple[int, int],
            circuit_breaker_strategy: _CircuitBreaker.NoCircuitBreakerStrategy,
        ) -> None: ...

generative_ai_inference: _GenerativeAI
circuit_breaker: _CircuitBreaker
