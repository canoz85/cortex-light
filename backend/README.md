# CortexLight Python backend

The backend is independent of the frontend and serves a small static knowledge dataset. It requires Python 3.10 or newer.

From PowerShell in the repository root, create a virtual environment and install the dependencies:

```powershell
py -3.12 -m venv backend\.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

Start the development server on the loopback interface:

```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

In a separate PowerShell window, run the backend tests from the repository root:

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -q tests
```

The API provides `GET /api/health`, `GET /api/knowledge/search?q=...`, and `GET /api/knowledge/expand/{nodeId}`. Search trims whitespace and matches concept labels case-insensitively; expansion includes direct incoming and outgoing relationships and their endpoints. Empty or unknown searches and unknown node IDs return empty fragments. No CORS middleware is enabled. To use the API with the frontend, select the remote provider and run Vite's same-origin development proxy as described in the [root README](../README.md).

Routes receive the asynchronous `KnowledgeProvider` contract through the `get_provider` FastAPI dependency. The default implementation is `StaticKnowledgeProvider`; another provider can be supplied by overriding that dependency.
