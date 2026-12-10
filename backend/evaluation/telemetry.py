import asyncio
import logging
import copy
from contextlib import contextmanager

from evaluation.models import InferenceMeasurement, NormalizationCounts


@contextmanager
def console_logging():
    """Display provider logs on stderr without changing the host's root logger."""
    logger = logging.getLogger("uvicorn.error")
    console = logging.StreamHandler()
    console.setLevel(logging.INFO)
    console.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    previous_level = logger.level
    logger.setLevel(logging.INFO)
    logger.addHandler(console)
    try:
        yield
    finally:
        logger.removeHandler(console)
        logger.setLevel(previous_level)
        console.close()


class InferenceCapture(logging.Handler):
    """Capture inference measurements and committed normalization counts for this task."""

    def __init__(self, normalization: NormalizationCounts | None = None, model_contexts: list | None = None):
        super().__init__(level=logging.INFO)
        self.owner = asyncio.current_task()
        self.measurements: list[InferenceMeasurement] = []
        self.normalization = normalization if normalization is not None else NormalizationCounts()
        self.model_contexts = model_contexts

    def emit(self, record):
        try:
            task = asyncio.current_task()
        except RuntimeError:
            return
        measurement = getattr(record, "inference", None)
        if task is self.owner and measurement is not None:
            self.measurements.append(InferenceMeasurement.model_validate(measurement))
        normalization = getattr(record, "normalization", None)
        if task is self.owner and normalization is not None:
            counts = NormalizationCounts.model_validate(normalization)
            self.normalization.normalized_concepts += counts.normalized_concepts
            self.normalization.enriched_descriptions += counts.enriched_descriptions
        model_context = getattr(record, "model_context", None)
        if task is self.owner and model_context is not None and self.model_contexts is not None:
            self.model_contexts.append(copy.deepcopy(model_context))


@contextmanager
def capture_inference(normalization: NormalizationCounts | None = None, model_contexts: list | None = None):
    logger = logging.getLogger("uvicorn.error")
    capture = InferenceCapture(normalization, model_contexts)
    previous_level = logger.level
    # Standalone CLI logging may otherwise suppress the provider's INFO measurements.
    logger.setLevel(logging.INFO)
    logger.addHandler(capture)
    try:
        yield capture.measurements
    finally:
        logger.removeHandler(capture)
        logger.setLevel(previous_level)
        capture.close()
