# CortexLight baseline evaluation

This is a small standalone CLI, separate from FastAPI and the frontend. It reuses `OllamaKnowledgeProvider` and the existing knowledge models and prompts. No API server, new package, reference answers, or LLM judge is required. Generated knowledge remains unverified until a human reviews it.

## Controlled paired context evaluation (Phase 8.3)

`context_dataset.json` is a separate, versioned, manually authored fixture for the same ten anchors as the baseline dataset. Each case has an anchor description and two directly connected neighbors with one incoming and one outgoing seed relationship. The original `dataset.json` is unchanged. The fixture is an inspectable experimental input, not a reference answer or independently verified ground truth.

From `backend`, with Ollama running and the model installed, run both conditions in one paired artifact:

```powershell
.\.venv\Scripts\python.exe -m evaluation paired --model llama3.1:latest --all --temperature 0.2 --seed 42 --expand-prompt-version v2 --concept-normalization strict
.\.venv\Scripts\python.exe -m evaluation paired --model llama3.1:latest --concept Cat --temperature 0.2 --seed 42 --expand-prompt-version v2 --concept-normalization strict
.\.venv\Scripts\python.exe -m evaluation report .\evaluation\runs\run-<uuid>.json
```

The first command evaluates all ten cases; the second is an alternative for a single case. Both commands invoke the selected model. `--concept` may be repeated, and `--dataset`, `--output-dir`, `--base-url`, and `--timeout` are available. Model and generation options use the same `OLLAMA_*` defaults as baseline runs. Invalid settings fail before a run; case failures are retained in the artifact, both conditions and later cases continue, and the CLI returns `1` for a partial run. An interrupted process may leave no completed artifact.

To compare context representations, run separate paired experiments with identical arguments and `--context-representation original` or `--context-representation semantic`:

```powershell
.\.venv\Scripts\python.exe -m evaluation paired --model llama3.1:latest --all --temperature 0.2 --seed 42 --expand-prompt-version v2 --concept-normalization strict --context-representation original
.\.venv\Scripts\python.exe -m evaluation paired --model llama3.1:latest --all --temperature 0.2 --seed 42 --expand-prompt-version v2 --concept-normalization strict --context-representation semantic
```

The flag overrides `CORTEXLIGHT_CONTEXT_REPRESENTATION`; unset defaults to `original`. In `semantic`, only the model-facing context is projected: concept IDs and edge IDs are removed, directed endpoints become canonical labels, and concepts retain labels and descriptions. Context-free prompt data is unchanged. The artifact records `context_representation` and each condition's exact `model_context` captured at prompt serialization. The context-free value is `null`; the context-aware value is `null` if the provider never reached serialization. `supplied_context` and `seed_context` remain the original ID-bearing graph context for validation and novelty calculations. Older paired artifacts load as `original` with an unknown (`null`) `model_context`; they remain reportable.

For each case, the runner constructs the seed graph deterministically with production identity and relationship hashes. It creates a new Ollama provider for each condition, initializes each fresh registry with copies of the same seed graph, and invokes the production `expand` method exactly once. Context-free gets the same seeded anchor description and registry but receives no context argument; context-aware receives the seed's exact structured one-hop context. The mode, model, temperature, seed, prompt version, normalization, timeout, URL, node IDs, labels, descriptions, and edges are recorded or held identical as appropriate. No inference is used to construct or initialize the seed graph. Provider validation and normalization apply to every generated response. The existing baseline `run` command is unchanged.

Each paired artifact stores the complete source dataset and canonical JSON SHA-256, configuration, the actual hashes of the system, search, context-free and context-aware prompt templates, response schema hashes, per-case seed context, and per-condition expansion mode, supplied context (`null` for context-free), annotations, measurements, and errors. The context-aware supplied context is recorded when the provider is called; a setup failure records `null`. Artifact creation is exclusive. The existing `report` command accepts both legacy baseline and paired artifacts; their schemas remain separate and old baseline artifacts remain readable.

For each successful condition, reports compare returned edges with that case's seed edges using exact directed endpoint identities and the provider's normalized relationship label. A match is a **structural repeat**; any other edge is structurally novel. `repeated_relationship_rate` is repeats divided by returned relationships, or `null` if none. `new_concept_count` counts returned concept IDs absent from the seed, per case. `novel_relationships_involving_existing_concepts` counts novel edges whose two endpoints were already in the seed. Correct novel relationship count is the number marked `yes` for correctness; correctness and direction ratios use only independently reviewed novel relationships, with unreviewed counts shown separately. All annotations start as `unreviewed`; no correctness is inferred from validation or novelty. Edit the existing annotation fields in a copy of the JSON artifact and rerun `report`.

Inference totals include measurements from both successful and failed operations, with separate measurement counts. Missing duration or token measurements are `null`, not zero. Token totals use Ollama's reported `prompt_eval_count` and `eval_count`; they do not imply a known total when some events lack counters.

Structural novelty is not semantic novelty: equivalent paraphrases or inversions may be counted as novel. Only validated, returned relationships and connected concepts are measured; rejected or filtered proposals are not scored. The two production prompts necessarily differ, and model tags, seed values, sampling, hardware, and server versions can affect results. The sample is small, manually authored, and not statistically representative. A context-aware result does not establish causal improvement without suitable repeated experiments and human review. Existing knowledge and model outputs are unverified. The runner currently uses the existing Ollama production provider; no model-specific scoring is used. No live benchmark is run by tests.

## Run evaluations

Use the existing backend virtual environment and start Ollama separately with your model already installed. From the repository root in PowerShell:

```powershell
cd backend
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --all
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --concept Cat
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --concept emv-contactless --concept "Deep Q-Network" --temperature 0.2 --seed 42
```

`--concept` matches a dataset ID or complete label case-insensitively. Repeat it for multiple cases; duplicates are removed and cases keep dataset order. Omitting selection evaluates the entire dataset. `--all` and `--concept` are mutually exclusive. Unknown cases are configuration errors.

Additional flags: `--dataset PATH`, `--output-dir PATH`, `--base-url URL`, `--timeout SECONDS`, `--temperature NUMBER`, and `--seed INTEGER`. Model, base URL, timeout, temperature and seed default to the same `OLLAMA_*` environment variables as production. Provider selection uses `CORTEXLIGHT_KNOWLEDGE_PROVIDER` if set and otherwise defaults to `ollama`. CLI flags take precedence. Provider error and inference logs are displayed on stderr; stdout retains the artifact path and JSON summary.

### Raw prompt and response logging

The CLI honors `CORTEXLIGHT_LOG_RAW_LLM` for Ollama runs using the same boolean parser as the backend. It defaults to false. Accepted values are `true`/`false`, `1`/`0`, `yes`/`no`, and `on`/`off`, ignoring case and surrounding whitespace. Invalid values are configuration errors (exit code `2`) before provider initialization or artifact creation. Static runs and reports do not use this setting.

From `backend`, enable it before an evaluation:

```powershell
$env:CORTEXLIGHT_LOG_RAW_LLM = 'true'
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --concept Cat --expand-prompt-version v2
```

This logs the complete system and user prompts and received raw response body to stderr, including responses rejected for HTTP errors, malformed JSON, schema errors, or semantic validation failures. Response logging happens before parsing and validation. Raw output may contain queries, descriptions, and generated content. Set the variable to `false` or unset it to disable raw logging. These logs are separate from evaluation artifacts; enabling them does not store rejected output in artifacts or change prompts, model options, validation, or inference calls.

The CLI temporarily adds an INFO console handler to the provider's `uvicorn.error` logger; the inference measurement handler alone does not display logs. It removes the console handler and restores the logger's level when evaluation ends, including on errors, leaving the root logger configuration unchanged.

### Select the expansion prompt

`CORTEXLIGHT_EXPAND_PROMPT_VERSION=v1` or `v2` selects the same expansion template as production. Unset means `v1`, preserving the original prompt verbatim. The `--expand-prompt-version` flag overrides the environment. Only exact lowercase `v1` and `v2` are valid; empty or invalid values fail before inference or artifact creation (exit code `2`), including for static runs.

From `backend`, run separate evaluations with the same model, cases, and generation options:

```powershell
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --all --temperature 0.2 --seed 42 --expand-prompt-version v1
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --all --temperature 0.2 --seed 42 --expand-prompt-version v2
```

Or select V2 through the environment:

```powershell
$env:CORTEXLIGHT_EXPAND_PROMPT_VERSION = 'v2'
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --concept Cat
```

These commands call the selected local model; run them only when you intend to collect model outputs. No live model benchmarks were run to implement prompt versioning. V2 asks for specific concepts and meaningful, correctly directed relationships, omitting uncertain claims. Neither template imposes a minimum number of incoming or outgoing relationships. Prompt instructions do not verify facts or establish a quality improvement; review annotations separately for every run.

### Select concept normalization

`CORTEXLIGHT_CONCEPT_NORMALIZATION=strict|enriched` selects the same mode as production. Unset means `strict`, preserving rejection of an anchor repeated in the generated concepts list. `--concept-normalization` overrides the environment. Only exact lowercase values are accepted; invalid selections exit with code `2` before inference or artifact creation. Static runs record the selection but do not normalize or enrich generated concepts.

From `backend`, collect separate runs while keeping prompts, cases, and generation options the same:

```powershell
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --all --expand-prompt-version v2 --temperature 0.2 --seed 42 --concept-normalization strict
.\.venv\Scripts\python.exe -m evaluation run --model llama3.1:latest --all --expand-prompt-version v2 --temperature 0.2 --seed 42 --concept-normalization enriched
```

Or set `$env:CORTEXLIGHT_CONCEPT_NORMALIZATION = 'enriched'` before running the CLI. These commands invoke the local model when you run them; no live benchmarks were used to implement this change.

Enriched mode accepts one representation of the existing anchor in the concepts list, reuses its canonical identity and label, and fills only an empty description. It preserves existing non-empty descriptions. It does not accept true self-loops or relax other semantic validation. The original five-item concepts limit still counts the repeated anchor. Prompts, output schemas, and inference calls are unchanged.

For an offline plumbing check, with `OLLAMA_MODEL`, `OLLAMA_TEMPERATURE` and `OLLAMA_SEED` unset:

```powershell
.\.venv\Scripts\python.exe -m evaluation run --provider static --concept Cat
```

Static output is labeled as static with `model`, `temperature`, and `seed` set to null; it is not a model quality baseline. The static dataset has no relationships for these initial requested labels. Static artifacts record the selected prompt version and template hashes for provenance even though no prompt is sent.

The runner prints progress to stderr, then the artifact path and an initial summary to stdout. Exit codes: `0` for a completed run without case failures or a valid report, `1` for a saved run containing failed cases, and `2` for invalid configuration, invalid artifacts, or file errors. Failures do not stop later concepts. Interrupted processes do not write a completed run; individual runs are sequential and do not retry inference automatically.

## Dataset and methodology

`dataset.json` contains a version string and a `concepts` list of unique `{ "id": "cat", "label": "Cat" }` records. IDs are evaluation case identifiers, separate from provider node IDs. The initial labels are Cat, Currency, Mammal, EMV Contactless, Deep Q-Network, Token, Paris, Gravity, Harry Potter, and TCP. There are deliberately no expected descriptions, relationships, directions, or scores. Ambiguous labels exercise the model's interpretation; reviewers must read the returned descriptions and record their interpretation in notes.

Each case gets a fresh provider registry and calls `resolve(label)`, then `expand(resolved.id)` once. Search is not run. Resolution registers the requested concept without inference, and the initial anchor description is empty under the current Ollama implementation. The artifact's `resolved` node preserves that original value. In enriched mode the expansion's `concepts` can contain the same anchor ID with its generated description, still unverified. Only provider-returned, validated concepts and directed relationships are stored in artifacts; rejected raw model outputs and unconnected proposals filtered out by the provider are not retained there. Failure records preserve the operation, exception type, message, available HTTP status, elapsed time, and available inference measurements.

Per-operation wall elapsed time is measured independently from the provider's inference duration. The existing inference log event now also carries structured measurements; the evaluation handler captures those events only for its own asyncio task. It restores the logger after each operation. Missing telemetry remains an empty inference list and missing token counters remain absent, not zero. An empty list can mean no inference (resolution/static) or no measurement from a custom provider. Do not run concurrent evaluation runners inside the same process because temporary logger-level changes are process-wide.

## JSON artifacts

Each run creates `runs/run-<uuid>.json` exclusively, refusing to overwrite an existing run. The default runs directory is ignored by Git. Use `--output-dir` to keep artifacts elsewhere.

The artifact has:

- `schema_version`, `run_id`, UTC `started_at` and `finished_at` timestamps.
- `configuration`: provider, configured model name, base URL, timeout, temperature, seed, `expand_prompt_version` (`v1` or `v2`), and `concept_normalization` (`strict` or `enriched`). Null temperature/seed means omitted and delegated to Ollama, not a known effective default.
- A snapshot of the full versioned `dataset` and its canonical JSON SHA-256 hash. `results` lists just the selected cases.
- `prompt_hashes`: SHA-256 of the exact UTF-8 system, search and selected expansion prompt templates, including the unused search template for provenance; `schema_hashes` identifies the unchanged generated-response schemas. Hashes include template whitespace (including the trailing space before JSON), exclude per-case data, and are calculated from the selected template rather than the version name. For Ollama runs, the runner rejects a provider whose prompt version or template differs from the recorded configuration before calling inference for that case.
- Per-case `case`, timestamp, success/failure, `resolved` anchor, `concepts`, `relationships`, and `operations`.
- Each concept wraps the exact returned `node` (`id`, `label`, `description`) and its annotation. Each relationship wraps the returned `edge` (`id`, `sourceId`, `targetId`, `label`) and its annotation. Direction is explicitly source → target. The anchor may also occur in `concepts` because expansion returns it.
- Operation measurements: elapsed seconds and any inference events with model name, duration seconds, and available `prompt_eval_count`/`eval_count` counters. Failure fields remain alongside any measurements collected before failure.
- Each operation's `normalization` records `normalized_concepts` (accepted repeated anchor representations) and `enriched_descriptions` (empty anchor descriptions actually filled). Normalizing an anchor with an existing description counts as one normalization and zero enrichments. Counts come from committed provider events; rejected responses record zero. Custom providers that emit no events also record zero. The task-scoped telemetry handler captures these events independently of the inference measurements.

Model tags, hashes and seeds improve traceability but do not guarantee reproducibility across model revisions, Ollama versions, hardware or sampling implementations. Actual resolved model digests and server versions are not currently collected.

Artifact `schema_version` remains `"1"`. Existing artifacts without `configuration.expand_prompt_version` load as V1; missing `configuration.concept_normalization` means strict mode, and missing normalization counters mean zero, regardless of the current environment. Their stored hashes, results, annotations, and quality metrics are preserved; saving adds the explicit defaults. This is backward reading compatibility; older strict readers may reject the added fields. Annotation literals remain exactly `"yes"`, `"no"`, and `"unreviewed"`.

Reports add `counts.discovered_concepts`: the number of returned non-anchor concepts across successful cases, counted per case rather than deduplicated across the entire run. The anchor is excluded by identity whether its description was enriched or not. Reports also sum the separate `normalization.normalized_concepts` and `normalization.enriched_descriptions` counters. Neither counter contributes to discoveries or relevance metrics. Description factuality is not independently scored.

## Manual annotation and reports

Keep the generated JSON as a record of the run. Optionally copy it to a separate reviewed JSON file, then edit only the `annotation` fields in your editor. Each judgement independently accepts `"unreviewed"`, `"yes"`, or `"no"`; leaving a field unchanged is valid. `reviewer` and `notes` are optional free text. No judgement is inferred from inference success, lack of errors, or another annotation.

For a returned concept, edit:

```json
"annotation": {
  "relevance": "unreviewed",
  "reviewer": "",
  "notes": ""
}
```

Assess whether the candidate concept and its description are relevant to the requested concept in the sense you are reviewing. `yes` means relevant; `no` means irrelevant. The requested anchor is input and is excluded from concept relevance metrics, even if annotated.

For each returned relationship, edit:

```json
"annotation": {
  "correctness": "unreviewed",
  "direction_correctness": "unreviewed",
  "reviewer": "",
  "notes": ""
}
```

Assess `correctness` as whether the asserted semantic relationship is appropriate between the two concepts, considering their descriptions. Assess `direction_correctness` separately as whether the predicate correctly runs from `sourceId` to `targetId`. Use reliable sources and record rationale or links in notes as needed. Leave a dimension unreviewed if ambiguous or outside your expertise; reviewing correctness does not automatically review direction. These are human judgements, not fabricated reference answers or automatically verified facts.

Recompute the report from the edited artifact:

```powershell
.\.venv\Scripts\python.exe -m evaluation report .\evaluation\runs\run-<uuid>.json
```

For concept relevance, relationship correctness, and direction correctness, `value = yes / (yes + no)`. Every metric reports `reviewed`, `positive`, `negative`, and `unreviewed` counts. With zero reviewed annotations, `value` is JSON `null`, never zero or an invented score. Only successful cases contribute candidate items; failed cases are separately counted and never treated as incorrect semantic answers. Inference failures therefore reduce coverage rather than silently reducing quality scores. Reports are computed on demand and are not cached inside the editable artifact.

The ten-case dataset is a starting diagnostic sample, not a statistically representative benchmark. Judgements are subjective and may be only partially reviewed. Metrics do not measure recall, coverage of all possible relationships, description factuality in isolation, or inter-reviewer agreement. Always compare sample and failure counts alongside ratios.

## Tests

From `backend`:

```powershell
.\.venv\Scripts\python.exe -m pytest -q tests
```

Evaluation tests inject deterministic clocks and mocked providers, and use mocked HTTP responses for the real Ollama provider. They cover environment and CLI prompt selection, exact template hashes, the hash of the template actually sent, configuration mismatches, and old artifact loading and reports. They do not require a model server or assign scores to real concepts.

`../tests/fixtures/gpt_oss_cat_expansion.json` represents the reported GPT-OSS Cat response pattern: a repeated Cat anchor alongside Animal, Pet, Feline, and Whiskers. It is a reconstructed regression fixture rather than a captured benchmark result or verified semantic reference. Backend and frontend tests share it to exercise normalization, enrichment, and four-concept discovery. Other deterministic tests cover rollback, conflicting descriptions, self-loops, annotation compatibility, and preservation of visual state and history.

Run the frontend tests and production build (including TypeScript checks) from the repository root:

```powershell
npm test
npm run build
```
