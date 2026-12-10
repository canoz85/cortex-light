from pathlib import Path

from evaluation.models import EvaluationRun


def save_run(run: EvaluationRun, directory: Path) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    # UUID run IDs plus exclusive creation prevent an evaluation from overwriting another.
    path = directory / f"run-{run.run_id}.json"
    with path.open("x", encoding="utf-8") as output:
        output.write(run.model_dump_json(indent=2) + "\n")
    return path


def load_run(path: Path) -> EvaluationRun:
    return EvaluationRun.model_validate_json(path.read_text(encoding="utf-8"))
