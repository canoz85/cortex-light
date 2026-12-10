import os


def validate_context_representation(value: str) -> str:
    if value not in ("original", "semantic"):
        raise ValueError("CORTEXLIGHT_CONTEXT_REPRESENTATION must be 'original' or 'semantic'")
    return value


def validate_expansion_mode(value: str) -> str:
    if value not in ("context-free", "context-aware"):
        raise ValueError("CORTEXLIGHT_EXPANSION_MODE must be 'context-free' or 'context-aware'")
    return value


def validate_concept_normalization(value: str) -> str:
    if value not in ("strict", "enriched"):
        raise ValueError("CORTEXLIGHT_CONCEPT_NORMALIZATION must be 'strict' or 'enriched'")
    return value


def raw_logging_enabled() -> bool:
    value = os.getenv("CORTEXLIGHT_LOG_RAW_LLM", "false").strip().lower()
    if value in ("1", "true", "yes", "on"):
        return True
    if value in ("0", "false", "no", "off"):
        return False
    raise ValueError("CORTEXLIGHT_LOG_RAW_LLM must be a boolean")
