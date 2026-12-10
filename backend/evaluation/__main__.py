import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

from config import raw_logging_enabled, validate_concept_normalization, validate_context_representation
from evaluation.artifacts import load_run, save_run
from evaluation.models import Dataset, RunConfiguration
from evaluation.paired import ContextDataset, PairedRun, evaluate_paired, summarize_paired
from evaluation.report import summarize
from evaluation.runner import evaluate
from evaluation.telemetry import console_logging
from providers.ollama_provider import OllamaKnowledgeProvider, get_expand_prompt
from providers.static_provider import StaticKnowledgeProvider

DEFAULT_DATASET = Path(__file__).with_name("dataset.json")


def load_dataset(path: Path) -> Dataset:
    return Dataset.model_validate_json(path.read_text(encoding="utf-8"))


def select_concepts(dataset: Dataset, requested: list[str] | None):
    if requested is None:
        return dataset.concepts
    keys = {value.strip().casefold() for value in requested}
    known = {key for case in dataset.concepts for key in (case.id.casefold(), case.label.strip().casefold())}
    unknown = keys - known
    if unknown:
        raise ValueError("Unknown concepts: " + ", ".join(sorted(unknown)))
    # Keep dataset order for reproducible comparisons, deduplicating repeated selections.
    return [case for case in dataset.concepts if case.id.casefold() in keys or case.label.strip().casefold() in keys]


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description="Run and manually review CortexLight knowledge baselines")
    commands = result.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="Resolve and expand dataset concepts into a new JSON artifact")
    run.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    selection = run.add_mutually_exclusive_group()
    selection.add_argument("--all", action="store_true", help="Evaluate the entire dataset (the default)")
    selection.add_argument("--concept", action="append", help="Dataset ID or label; repeat to select several")
    run.add_argument("--provider", choices=("ollama", "static"), default=os.getenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "ollama"))
    run.add_argument("--model", default=os.getenv("OLLAMA_MODEL"))
    run.add_argument("--base-url", default=os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434"))
    run.add_argument("--timeout", type=float, default=os.getenv("OLLAMA_TIMEOUT_SECONDS", "120"))
    run.add_argument("--temperature", type=float, default=os.getenv("OLLAMA_TEMPERATURE"))
    run.add_argument("--seed", type=int, default=os.getenv("OLLAMA_SEED"))
    run.add_argument("--expand-prompt-version", choices=("v1", "v2"),
                     default=os.getenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", "v1"))
    run.add_argument("--concept-normalization", choices=("strict", "enriched"),
                     default=os.getenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", "strict"))
    run.add_argument("--output-dir", type=Path, default=Path(__file__).with_name("runs"))
    paired = commands.add_parser("paired", help="Evaluate each fixed seed graph in both expansion modes")
    paired.add_argument("--dataset", type=Path, default=Path(__file__).with_name("context_dataset.json"))
    choice = paired.add_mutually_exclusive_group()
    choice.add_argument("--all", action="store_true")
    choice.add_argument("--concept", action="append")
    paired.add_argument("--model", default=os.getenv("OLLAMA_MODEL"))
    paired.add_argument("--base-url", default=os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434"))
    paired.add_argument("--timeout", type=float, default=os.getenv("OLLAMA_TIMEOUT_SECONDS", "120"))
    paired.add_argument("--temperature", type=float, default=os.getenv("OLLAMA_TEMPERATURE"))
    paired.add_argument("--seed", type=int, default=os.getenv("OLLAMA_SEED"))
    paired.add_argument("--expand-prompt-version", choices=("v1", "v2"), default=os.getenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", "v1"))
    paired.add_argument("--concept-normalization", choices=("strict", "enriched"), default=os.getenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", "strict"))
    paired.add_argument("--context-representation", choices=("original", "semantic"),
                        default=os.getenv("CORTEXLIGHT_CONTEXT_REPRESENTATION", "original"))
    paired.add_argument("--output-dir", type=Path, default=Path(__file__).with_name("runs"))
    report = commands.add_parser("report", help="Calculate quality metrics from reviewed annotations only")
    report.add_argument("artifact", type=Path)
    return result


def main(argv: list[str] | None = None) -> int:
    command_parser = parser()
    args = command_parser.parse_args(argv)
    try:
        if args.command == "report":
            payload = json.loads(args.artifact.read_text(encoding="utf-8"))
            report = summarize_paired(PairedRun.model_validate(payload)) if payload.get("artifact_type") == "context-paired" else summarize(load_run(args.artifact))
            print(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False))
            return 0
        get_expand_prompt(args.expand_prompt_version)
        validate_concept_normalization(args.concept_normalization)
        if args.command == "paired":
            validate_context_representation(args.context_representation)
            data = ContextDataset.model_validate_json(args.dataset.read_text(encoding="utf-8-sig"))
            selected = select_concepts(data, args.concept)
            configuration = RunConfiguration(provider="ollama", model=args.model.strip() if args.model else None,
                temperature=args.temperature, seed=args.seed, base_url=args.base_url.rstrip("/"),
                timeout_seconds=args.timeout, expand_prompt_version=args.expand_prompt_version,
                concept_normalization=args.concept_normalization)
            log_raw = raw_logging_enabled()

            def paired_factory(mode):
                return OllamaKnowledgeProvider(base_url=configuration.base_url, model=configuration.model or "",
                    timeout_seconds=configuration.timeout_seconds, temperature=configuration.temperature, seed=configuration.seed,
                    expand_prompt_version=configuration.expand_prompt_version, concept_normalization=configuration.concept_normalization,
                    expansion_mode=mode, log_raw_llm=log_raw, context_representation=args.context_representation)

            paired_factory("context-free")
            paired_factory("context-aware")
            with console_logging():
                paired_run = asyncio.run(evaluate_paired(data, selected, configuration, paired_factory,
                    context_representation=args.context_representation,
                    on_case=lambda case: print(f"{case.case.label}: " + ", ".join(
                        f"{item.expansion_mode}={item.status}" for item in case.conditions), file=sys.stderr)))
            args.output_dir.mkdir(parents=True, exist_ok=True)
            path = args.output_dir / f"run-{paired_run.run_id}.json"
            with path.open("x", encoding="utf-8") as output:
                output.write(paired_run.model_dump_json(indent=2) + "\n")
            print(str(path.resolve()))
            print(json.dumps(summarize_paired(paired_run), ensure_ascii=False, indent=2, allow_nan=False))
            return 1 if any(item.status == "failed" for case in paired_run.results for item in case.conditions) else 0
        dataset = load_dataset(args.dataset)
        selected = select_concepts(dataset, args.concept)
        if args.provider not in ("ollama", "static"):
            raise ValueError(f"Unknown evaluation provider: {args.provider}")
        if args.provider == "static":
            if args.model is not None or args.temperature is not None or args.seed is not None:
                raise ValueError("Static runs do not use model, temperature or seed; unset Ollama model/options or use --provider ollama")
            configuration = RunConfiguration(provider="static", expand_prompt_version=args.expand_prompt_version,
                                             concept_normalization=args.concept_normalization)
            factory = StaticKnowledgeProvider
        else:
            log_raw_llm = raw_logging_enabled()
            configuration = RunConfiguration(
                provider="ollama", model=args.model.strip() if args.model else None,
                temperature=args.temperature, seed=args.seed,
                base_url=args.base_url.rstrip("/"), timeout_seconds=args.timeout,
                expand_prompt_version=args.expand_prompt_version,
                concept_normalization=args.concept_normalization,
            )

            def factory():
                return OllamaKnowledgeProvider(
                    base_url=configuration.base_url, model=configuration.model or "",
                    timeout_seconds=configuration.timeout_seconds, temperature=configuration.temperature,
                    seed=configuration.seed,
                    expand_prompt_version=configuration.expand_prompt_version,
                    log_raw_llm=log_raw_llm,
                    concept_normalization=configuration.concept_normalization,
                )

            # Validate provider configuration before starting a run; this performs no I/O.
            factory()
        with console_logging():
            run = asyncio.run(evaluate(dataset, selected, factory, configuration, on_case=lambda case:
                print(f"{case.case.label}: {case.status}" + (f" ({case.error})" if case.error else ""), file=sys.stderr)))
        path = save_run(run, args.output_dir)
        print(str(path.resolve()))
        print(json.dumps(summarize(run), ensure_ascii=False, indent=2, allow_nan=False))
        # Completed partial runs are saved and remain reviewable, but signal failures to scripts.
        return 1 if any(case.status == "failed" for case in run.results) else 0
    except (ValueError, OSError) as error:
        command_parser.error(str(error))
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
