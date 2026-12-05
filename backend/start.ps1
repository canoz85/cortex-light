Set-Location $PSScriptRoot

$env:CORTEXLIGHT_KNOWLEDGE_PROVIDER = "ollama"
$env:OLLAMA_MODEL = "qwen2.5:7b"
$env:OLLAMA_BASE_URL = "http://127.0.0.1:11434"
$env:OLLAMA_TIMEOUT_SECONDS = "120"
$env:CORTEXLIGHT_LOG_RAW_LLM = "true"
$env:OLLAMA_TEMPERATURE = "0.1"
$env:OLLAMA_SEED = "42"

.\.venv\Scripts\python.exe -m uvicorn main:app --reload