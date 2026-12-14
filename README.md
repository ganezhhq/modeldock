<p align="center">
  <img src="docs/readme/mark.png" alt="" width="84">
</p>

<h1 align="center">ModelDock</h1>

<p align="center">A self-hosted workspace for model chat, document Q&amp;A, vectors, and fine-tuning.</p>

<p align="center">
  <img src="https://img.shields.io/badge/hosting-self--hosted-7857df" alt="hosting self-hosted">
  <img src="https://img.shields.io/badge/frontend-TypeScript-4e74d6" alt="frontend TypeScript">
  <img src="https://img.shields.io/badge/backend-Python-4e74d6" alt="backend Python">
</p>

<p align="center"><strong><a href="#quick-start">Get started</a> &nbsp;·&nbsp; <a href="#docker-compose">Docker Compose</a></strong></p>

<p align="center">
  <img src="docs/readme/overview.png" alt="ModelDock connects to model servers for chat and document Q&amp;A and supports Qdrant for vector storage" width="840">
</p>

ModelDock runs locally by default and supports Ollama, OpenAI-compatible inference endpoints, and Qdrant.

## Quick start

Install [Node.js 22](https://nodejs.org/) and [Python 3.13](https://www.python.org/downloads/). Then clone the repository and install the dependencies.

```powershell
git clone https://github.com/ganezhhq/modeldock.git
cd modeldock
python -m venv .venv
.\.venv\Scripts\python -m pip install -r backend/requirements.txt
npm ci
npm run dev:lite
```

On macOS or Linux, use `.venv/bin/python` in place of `.\.venv\Scripts\python`. Open [ModelDock](http://127.0.0.1:3000) and complete first-run setup. Choose SQLite for a local installation, create an owner account, then add a model server under **Connections**. With Ollama running and a chat model installed, select **Use in chat** on the connection to open the Playground.

The lightweight launcher starts the UI and API. If Docker is available, `npm run dev` also starts RabbitMQ and the Celery worker for background indexing. If the default ports are occupied, set both ports before starting either launcher. For example, in PowerShell:

```powershell
$env:PORT = '3001'
$env:MODELDOCK_API_PORT = '8001'
npm run dev:lite
```

Use [port 3001](http://127.0.0.1:3001) with those settings.

## Docker Compose

Run the following command from the repository root.

```sh
docker compose --profile vectors up --build -d
```

Open [ModelDock on port 8080](http://127.0.0.1:8080). Caddy provides one local URL for the Next.js UI and FastAPI API. RabbitMQ, Celery, and Qdrant run on the private Compose network. The stack uses named volumes for application state, the broker, and vectors. Inference runs separately. By default the Compose API expects model servers at `host.docker.internal` on ports `11434` or `1234`.

## Workspace

| Area | What you can do |
| --- | --- |
| **Playground** | Stream replies, reopen saved conversations, stop or regenerate a reply, and adjust generation settings. |
| **Connections** | Register and test Ollama, OpenAI-compatible, and Qdrant endpoints. ModelDock encrypts saved API keys. |
| **Knowledge** | Upload text PDFs, TXT, Markdown, and DOCX files up to 4 MiB. Index them into writable Qdrant collections and inspect the passages used to answer a question. |
| **Vector Explorer** | Browse collections and point payloads, run similarity searches, and make collection or point changes when write access is enabled. |
| **Training** | Validate JSONL or import public Hugging Face Dataset Viewer rows, preview examples, and queue LoRA runs on a configured local runner. The run inspector displays available metrics, recent logs, and adapter files. |
| **Workflows** | Configure, save, and run versioned templates for basic chat, document ingestion, and retrieval-augmented question answering. |

### Service configuration

Set these variables before starting the API and worker to approve exact connection endpoints.

| Variable | Local development default |
| --- | --- |
| `MODELDOCK_OLLAMA_URL` | `http://127.0.0.1:11434` |
| `MODELDOCK_COMPATIBLE_URL` | `http://127.0.0.1:1234/v1` |
| `MODELDOCK_QDRANT_URL` | `http://127.0.0.1:6333` |
| `MODELDOCK_DATA_DIR` | `.modeldock` in the project directory |

Document indexing needs both a writable Qdrant connection and an embedding model such as Ollama's `all-minilm`. Chat can use a separate inference model.

### Fine-tuning

For JSONL, each row needs an `instruction` and an `output` string. The `input` string is optional. For Hugging Face, paste a public dataset URL in **Training**, choose a split, and map the text columns. Imports accept up to 1,000 rows and 4 MiB of normalized data.

The local LoRA runner uses CUDA PyTorch, LlamaFactory, and approved local Qwen2-family weights. In the runner environment, set `PYTHONPATH` to the backend directory, `MODELDOCK_TRAINING_MODEL` to the weights directory, `MODELDOCK_LF_VERSION` to the approved installed LlamaFactory version, and `MODELDOCK_DATA_DIR` to the same absolute data directory used by the API. After setup, start the runner with `python -m modeldock.training`. The runner writes outputs to `runs/<job-id>` within the data directory. A real hardware validation run is still pending.

## Storage and recovery

SQLite is the default. For PostgreSQL, provide an existing database and an account with permission to create schemas. ModelDock creates its own `modeldock` schema. Set `MODELDOCK_POSTGRES_HOST` on the API and worker to approve a PostgreSQL host other than `127.0.0.1`.

Stop the API, worker, and training runner before backing up the installation. Preserve the entire data directory, including configuration and key files. For PostgreSQL, also back up its database. Snapshot external Qdrant collections separately. For an owner password reset, set `PYTHONPATH` to the backend directory and run `python -m modeldock.admin reset-password` in the application environment.

## Development

- `apps/web` houses the Next.js UI and shadcn/ui components.
- `backend/modeldock` houses the FastAPI API, workers, and service adapters.
- `deploy` contains the Docker and Caddy configuration.

```powershell
npm run build
$env:PYTHONPATH = 'backend'
.\.venv\Scripts\python -m unittest discover -s backend/tests -v
```

See the [implementation plan](implementation.md) for acceptance criteria and remaining work, including remote runner pairing, DynamoDB storage, and production HTTPS deployment.
