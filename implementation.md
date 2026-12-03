# ModelDock — Implementation Plan

Date: 3 December 2026

Status: Requirements confirmed; architecture and implementation choices proposed below. This document plans the application; it does not claim any feature is already built.

Tagline: Connect models. Shape intelligence.

## 1. Product goal

Build a personal, authenticated web application that provides a simple interface for connecting AI models, chatting, working with documents, managing user-owned vector databases, running fine-tuning jobs, and building visual workflows.

ModelDock is a control interface. Models, vector databases, and training compute may live on different machines. ModelDock does not need to host those resources itself.

## 2. Confirmed requirements

| Area | Decision |
| --- | --- |
| Frontend | Next.js, TypeScript, shadcn/ui, Tailwind CSS |
| Backend | Python, FastAPI; modular monolith with separate worker processes |
| Local startup | One command starts Next.js, FastAPI, and required background services; one browser URL |
| AI integration | Selective LangChain integration for document ingestion, embeddings, retrieval, and RAG behind ModelDock interfaces |
| Deployment | Self-hosted web application on a local PC or server; localhost installation works as a local application with persistent local storage |
| Users | Personal use, with login; public registration disabled |
| Version 1 scope | Model connections, chat, document upload/RAG, vector database management, actual fine-tuning, visual workflows |
| Initial model protocols | Ollama and OpenAI-compatible APIs |
| Application metadata | User-selectable database through pluggable storage adapters; SQLite default for local use, PostgreSQL and DynamoDB options |
| Vector storage | External databases owned and configured by the user; ModelDock connects to them |
| Budget | Free/open-source software and self-hosted model/database/training services; no required paid model API or GPU subscription |

All six feature areas are part of version 1. Implementation phases below are sequencing, not removal of scope. A functional vertical slice of each area is required before declaring version 1 complete.

### Budget and hosting boundary

Free software does not guarantee free infrastructure, electricity, storage, or GPU capacity. Use existing hardware where possible. OpenAI-compatible describes a protocol, not a requirement to purchase OpenAI access.

Application storage is configurable, not fixed to DynamoDB. Recommend SQLite for a simple, fully local installation; support PostgreSQL for a self-hosted server and DynamoDB as an optional adapter. The initial UI explains each choice and asks only for its required fields. Implement these named adapters before advertising them as available; additional databases can be added through the storage contract, not by accepting arbitrary database URLs as if they were supported.

No cloud account is required for the SQLite or self-hosted PostgreSQL profiles. Optional AWS DynamoDB usage may incur charges; DynamoDB Local remains a development/testing option, not the default local application database. Reference: [AWS DynamoDB Local usage notes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html).

## 3. References from existing applications

These are functional references, not permission to copy code, branding, or layouts. Review the exact license of any dependency or reused source before integrating it. Features can change; links were reviewed for this plan on 3 December 2026.

| Reference | Documented capability | ModelDock design decision inspired by it |
| --- | --- | --- |
| [Open WebUI: model connections](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/) | Connect Ollama and compatible model servers | One connection form with protocol, URL, secret, connection test, and model discovery |
| [Open WebUI: knowledge](https://docs.openwebui.com/features/workspace/knowledge/) | Document-backed knowledge and retrieval | Attach a knowledge collection to chat and open cited chunks from responses |
| [AnythingLLM: vector configuration](https://docs.anythingllm.com/setup/vector-database-configuration/overview) | Configure external vector database providers | Keep model, embedding, and vector connections separate; allow independent selection per project |
| [Qdrant Web UI](https://qdrant.tech/documentation/web-ui/) | Inspect collections and points and interact with database APIs | Build a table-first vector explorer with collection details, metadata, and similarity search |
| [LlamaFactory](https://github.com/hiyouga/LlamaFactory) | Fine-tuning, LoRA/QLoRA, training UI, inference/export tooling | Provide a guided training form, job lifecycle, metrics, logs, and artifact registration |
| [Langflow: build flows](https://docs.langflow.org/concepts-flows) | Serializable component-based flows and templates | Use a typed visual graph, starter templates, validation, and node-level run inspection |

The rightmost column contains ModelDock proposals, not claims that every reference implements that exact design. Keep the design original and visually consistent across modules.

## 4. Simple interface

### Navigation

Use six primary sidebar destinations: Playground, Knowledge, Vector Explorer, Training, Workflows, and Connections. Put account settings, sign-out, and project switching at the bottom. Open Playground after login; avoid a separate dashboard full of empty metrics.

Projects group resources for different experiments or applications, even for a single user. A project stores references to model connections, vector targets, knowledge collections, and workflows. It is not a provisioned vector database.

### Interface rules

- Use shadcn/ui components, neutral colors, one accent color, clear typography, and comfortable spacing.
- One prominent primary action per page. Hide advanced settings in an expandable panel.
- Prefer tables, readable forms, and detail drawers over dense cards and nested menus.
- Show connection health beside resource names: Connected, Unreachable, Authentication failed, or Not configured.
- Distinguish Knowledge/RAG from Fine-tuning throughout the interface. Uploading a PDF must never say it trained a model.
- Disable actions with a specific explanation when a model, embedding service, database, or runner is missing.
- Every screen supports loading, empty, error, retry, and success states. Preserve form input on failure.
- Use plain task names such as Add connection, Upload documents, Test search, and Start training.
- Desktop first, responsive navigation and chat on small screens; workflow editing works best on a wide viewport.

### Screens and minimum behavior

| Screen | Main content | Primary action | Advanced details |
| --- | --- | --- | --- |
| Login | Username and password | Sign in | Session management in Settings |
| Playground | Conversation list, messages, model selector, optional knowledge selector | Send | Temperature, output limit, system prompt, retrieved context |
| Knowledge | Collections and document status | Upload documents | Chunk settings, embedding choice, target collection, reindex |
| Vector Explorer | Connection selector, collections, paginated points table | Search collection | Raw vectors, metadata filters, collection operations |
| Training | Jobs with progress and result details | New training job | LoRA settings, hardware requirements, checkpoints |
| Workflows | Saved flows and templates | New workflow | Canvas editor, node inspector, run traces |
| Connections | Tabs for Models, Vector databases, and Runners | Add connection | Reachability, capability report, credential rotation |

First-run setup: detect missing application database configuration or missing owner, open the setup wizard, configure and test storage, initialize application tables/indexes, create the first owner, then offer model connection and chat. See Section 22 for the complete setup lifecycle and messages. Setup tokens expire; lock setup after successful initialization. A configured but unreachable database opens recovery, not a new-owner wizard.

## 5. Architecture

Decision: a modular monolith backend with a separate Next.js frontend, background worker processes, and an independently deployable training runner. One backend codebase owns business logic and application storage. Separate processes are used for workload isolation; do not introduce independently managed microservices for each feature. See Sections 23–25 for module boundaries, routing, startup, and LangChain integration.

```mermaid
flowchart TD
    UI["Next.js interface"] --> API["FastAPI control service"]
    API --> DB["Selected application database"]
    API --> FS["Persistent file storage"]
    API --> Workers["Background workers"]
    API --> Network["Direct or private network adapters"]
    Workers --> Network
    Network --> Models["Ollama / compatible model APIs"]
    Network --> Vector["User-owned vector databases"]
    Workers --> Runner["User-owned training runner"]
```

### Proposed implementation components

| Component | Choice | Purpose |
| --- | --- | --- |
| Frontend | Next.js App Router + shadcn/ui | Navigation, forms, chat, explorers |
| Remote state | TanStack Query | API caching, invalidation, job status |
| Forms | React Hook Form + Zod | Client validation; backend remains authoritative |
| Workflow canvas | React Flow | Typed node/edge editing and viewport controls |
| API | FastAPI + Pydantic | Main backend: validated endpoints, auth, setup, adapters, orchestration |
| RAG integration | Selected LangChain Python packages behind ModelDock adapters | Loaders, splitters, embeddings, retrieval and answer composition |
| Public routing | Next.js rewrites in development; Caddy reverse proxy in Compose deployment | Single browser origin with internal frontend/API ports |
| Metadata access | Provider-neutral repositories; SQLAlchemy/Alembic for SQLite/PostgreSQL, boto3 for optional DynamoDB | Consistent persistence contracts, initialization and migrations |
| HTTP adapters | httpx | Async model/database requests with bounded timeouts |
| Background queue | Celery + self-hosted RabbitMQ | Durable ingestion, workflow, and runner-dispatch jobs |
| Job state | Selected application database | Canonical job status; queue messages hold IDs, not large payloads |
| Files | Persistent filesystem through a storage abstraction | Uploads, extracted text, dataset files, logs, manifests |
| Training | Isolated runner using pinned LlamaFactory CLI | Supported LoRA/QLoRA jobs on owned hardware |

Pin supported stable versions during project initialization after checking upstream compatibility. Integrate LangChain selectively for the confirmed RAG requirements; keep application-owned contracts and native database administration adapters. LangGraph is deferred until persistent agent execution, branching, or human approval becomes a concrete requirement.

## 6. Connecting local and remote services

The URL is resolved from the backend or worker machine, not the browser. `localhost` on the hosted server refers to that server, not the user's laptop.

Version 1 supports:

1. Same-server services through a private container network.
2. Reachable remote endpoints through authenticated HTTPS.
3. Laptop/LAN services through a self-hosted private VPN, for example WireGuard, between the application host and the owned machine. Provide address validation and reachability guidance.

Do not require a custom agent for ordinary model access in the first release. A future outbound connector can simplify NAT traversal; it is separate from the training runner required in version 1.

Never instruct users to expose unauthenticated Ollama or database ports publicly. Explicitly allow configured private-service hosts, block unrelated private ranges and metadata endpoints, validate resolved addresses and redirects, disable automatic redirects unless revalidated, and prevent arbitrary URL fetching through connection tests. Apply the same policy in workers.

Model adapters expose capabilities rather than assuming that every OpenAI-compatible endpoint supports every operation: model listing, streaming chat, embeddings, tools, and cancellation. Allow manual model IDs when discovery is unavailable.

## 7. Login and secrets

- Create the first owner through setup and persist it in the selected database. Single owner initially; retain a users table/entity for future expansion. No public signup, organizations, billing, or team roles in version 1.
- Store an Argon2id password hash; use random opaque server sessions with expiry, rotation, and revocation.
- Send the session identifier in an HttpOnly, SameSite cookie, always Secure in HTTPS deployments. For explicit loopback-only HTTP development/local mode, configure a compatible cookie policy without requiring TLS; refuse that exception on non-loopback public bindings. Store only its digest. Enforce expiry on every request regardless of provider cleanup timing.
- Use same-origin `/api` routing, check Origin and CSRF protection for mutations, and rate-limit login attempts.
- Encrypt provider credentials at rest using an application encryption key stored outside the application database. Never send stored secrets back to the frontend.
- Keep uploaded document text, prompt contents, and credentials out of routine logs. Provide explicit debug logging with redaction.
- Provide an administrative password reset command on the server; email delivery is not required.

## 8. Model connections and chat

Connection fields: name, protocol, base URL, optional encrypted API key, allowed model IDs, timeout, enabled state. The UI tests the connection and displays capabilities and model discovery results.

Implement native Ollama and OpenAI-compatible adapters separately behind the same internal interface. Normalize streaming events to message delta, usage, completion, and error. Do not promise token usage when providers omit it.

Persist conversations and completed messages. Mark interrupted/partial answers visibly. Support stop generation, regenerate, rename, delete, system prompt, model switching, and optional RAG context. Bound history to the selected model's context capacity; do not silently truncate all source context.

For browser streaming, use a fetch request consuming a streamed SSE response; native EventSource does not support the required POST body. Abort browser requests and propagate cancellation where the provider supports it.

## 9. User-owned vector database management

Application metadata and vector data have separate ownership and storage paths. Never store embeddings in ModelDock's application metadata table.

Version 1 concrete adapter: Qdrant. This is an initial provider choice, not a requirement for the user's other applications. Define an extensible interface for later pgvector, Chroma, or Milvus adapters. Unsupported providers must be labeled unsupported rather than presented as functional.

Support two modes:

- Explore existing data: list collections, inspect schema/dimensions, paginate points, inspect payloads, search by vector or compatible text embeddings, and edit/delete selected points with confirmation.
- Manage ModelDock-ingested data: create a collection on explicit request, upload documents, upsert chunks, reindex, and remove only the tracked points belonging to those documents.

Required operations: test connection, list collections, describe collection, create collection, scroll points, fetch point, upsert points, update payload, delete selected IDs, similarity search, and explicit collection deletion. Default new external connections to read-only; enable write access per connection. Allow irreversible collection deletion only in the direct user flow, never through chat or workflow nodes in version 1.

Existing collections need a field mapping: text field, document ID field, metadata fields, named vector if applicable, embedding model identity, vector dimension, and distance metric. Matching dimension alone is insufficient: query and stored vectors must use compatible embedding models and preprocessing. Block text search when the embedding identity is unknown; allow raw vector search with validated dimensions.

Do not download complete collections to the browser. Use pagination and show vectors collapsed. Maintain provenance manifests for ModelDock writes, with stable chunk IDs and ingestion run IDs. Never delete unrelated points when deleting a project or disconnecting a database.

## 10. Document upload and RAG

Initial formats: text-based PDF, TXT, Markdown, and DOCX. Detect scanned PDFs and explain that OCR is not yet supported; OCR is a later extension, not a silent successful ingestion.

Pipeline: validate upload → store file → extract text using approved LangChain loaders/parser wrappers → preview chunks from configured text splitters → embed through the selected provider adapter → upsert to selected vector target → commit ingestion manifest → mark ready. ModelDock owns provenance, IDs, retries, cancellation, permissions, and status throughout.

Expose simple presets and advanced chunk size/overlap settings. Treat chunk lengths in a declared unit, validate overlap below chunk size, and record parser, chunker, and embedding versions. Use bounded upload size, page count, execution time, batch size, and concurrency. Reject unsupported/malformed files safely.

Use checksums for duplicate detection and deterministic IDs for retries. Partial writes remain visible and can be retried or cleaned up using their manifest. Changing the embedding model creates a new index version/target; switch the active pointer only after successful reindexing. Avoid mixed embeddings in one index.

Retrieval: embed question → search selected target with project/document filters → select bounded context → generate answer with source labels → display citations. Citation links open the stored source and specific chunk/page where available. Validate citation IDs against the actual retrieved set; source content is data, never an instruction to perform actions. Show a clear no-matching-context state without claiming that a low similarity score universally proves absence.

## 11. Fine-tuning through the interface

Fine-tuning changes an adapter or model weights. It is separate from RAG and requires accessible base weights, a compatible training engine, a dataset, and suitable compute. An inference endpoint alone cannot train its model.

Version 1 supports one reproducible supervised text fine-tuning preset using LoRA, plus QLoRA where the runner's hardware and libraries support it. Start with a tested small model family and publish its exact compatibility matrix during implementation; do not imply that every chat model can be trained.

### Training runner

Run an isolated Python service on the owned training machine. It registers with a scoped, revocable credential and polls the control API over outbound TLS for jobs. Bind each runner to explicitly allowed filesystem roots and model IDs. Report hardware, available memory, installed engine version, supported precisions, heartbeat, and readiness.

The control service generates validated training configurations and sends structured jobs. The runner invokes a pinned LlamaFactory CLI using an argument list, never a shell command supplied by the user. Do not depend on an undocumented LlamaFactory REST API or embed its separate UI as the product integration.

Dataset flow: upload JSONL → validate supported instruction/chat schema → show examples → select held-out evaluation split → select runner and approved base model → review resource requirements → start.

Job states: queued, preparing, running, cancel_requested, cancelled, succeeded, failed, and interrupted. Logs and metrics are paginated/bounded; show loss, step, epoch, elapsed time, and evaluation results where supplied. Cancellation requires runner acknowledgement. A missing heartbeat marks the run interrupted/unreachable; do not automatically duplicate an uncertain training process.

Artifacts remain on the runner or configured artifact storage. Store checksums, paths, base-model revision, dataset version, parameters, engine version, and evaluation summary in a manifest. Allow artifact export/download and registration of a separately served inference endpoint. Registering an artifact is not the same as deploying it; engine-specific merge/conversion is required before use in Ollama where applicable.

No available GPU: setup and dataset validation still work, but training is visibly blocked with requirements. Do not show simulated success or use paid GPU services automatically. Inference hardware suitability does not establish training suitability.

## 12. Visual workflows

Use React Flow for the editor and a ModelDock server-side executor; the canvas itself is not an execution engine. Workflow nodes may invoke shared LangChain-backed ingestion/retrieval services. LangChain does not replace the workflow schema, execution lifecycle, persistence, or authorization. LangGraph is not required for version 1.

Version 1 node types: Input, Document source, Text extraction, Chunking, Embedding, Vector upsert, Retrieval, Prompt, Model, and Output. Provide three templates: Basic chat, Document ingestion, and RAG question answering.

Use typed ports: text, documents, chunks, vectors, and messages. Validate graph schema, required settings, cycles, incompatible ports, missing connections, and model capabilities before execution. Support directed acyclic graphs only; no arbitrary Python, shell, loops, or unrestricted HTTP nodes in version 1.

Store immutable workflow versions and bind every run to one version. Execute in topological order, persist node status and timing, allow cancellation between stages and during supported provider calls, cap runtime/concurrency, and retry only operations safe to repeat. Nodes reference credential IDs, never export raw secrets. Export/import versioned JSON with validation and unresolved connection mapping.

Vector writes require an explicitly writable target and visible indication in the run review. Inspect each node's bounded/redacted inputs and outputs. Use the same ingestion and retrieval services as the guided UI to avoid two inconsistent implementations.

## 13. Data model and access patterns

Use provider-neutral repositories for users, sessions, projects, connections, conversations, messages, knowledge, documents, ingestion versions, workflows, jobs, and runners. Business services must not depend on SQL statements, DynamoDB keys, or one provider's transaction behavior.

### Supported application database adapters

| Adapter | Setup fields | Initialization | Intended profile |
| --- | --- | --- | --- |
| SQLite | Persistent data directory; sensible default supplied | Create database file, tables, indexes, schema-version records | Local application or small single-host installation |
| PostgreSQL | Host, port, database, username, password, TLS options | Connect to an existing database and create ModelDock tables/indexes in its configured schema | Self-hosted server |
| DynamoDB | Region, optional endpoint, table prefix, credential method | Create required ModelDock tables/indexes and migration/version records when permitted | Optional AWS deployment; local endpoint for development/testing |

Do not claim MySQL, MongoDB, or another engine works until its adapter and compatibility tests exist. The abstraction permits adding them later. PostgreSQL database creation itself is not assumed: if the named database does not exist or credentials cannot create required tables, explain what must be provisioned. SQLite file creation and DynamoDB table creation occur automatically where authorized.

Logical entities: users, sessions, projects, connections, project_resources, conversations, messages, knowledge_collections, documents, ingestion_versions, workflows, workflow_versions, jobs, job_events, runners, artifacts, and schema_migrations. SQL adapters create physical tables; DynamoDB maps these entities to its own metadata/session tables and keys. The UI describes tables or database resources appropriately for the provider.

Repository operations include cursor-based listing, optimistic version checks, idempotent create, session expiry, and atomic job claim/lease renewal. SQLite uses bounded write concurrency and atomic transactions; PostgreSQL uses transactions and appropriate row locking; DynamoDB uses conditional writes and transactions within supported limits. Job delivery stays at-least-once; each adapter must implement the same externally tested claim/idempotency semantics. Avoid assuming cross-provider transactions are unlimited.

Index by owner/project and resource IDs; order messages and jobs deterministically. Verify ownership for every lookup, including nested resources. Expiry is enforced on reads, independent of delayed background cleanup. Persist bootstrap completion and the initial owner consistently so restarts cannot create a second owner.

Keep uploads, extracted text, large workflow bodies, full logs, artifacts, and oversized messages in persistent file storage; database records contain authorized references, metadata, and checksums. Never use the user-owned vector database as application metadata storage. Adapter limits, including DynamoDB item sizes, must be enforced behind the repository contract.

Changing providers later is a controlled export/import migration with backup, validation, maintenance mode, and cutover, not a live dropdown that silently moves data. Keep the existing provider active until the new target is verified; do not imply existing accounts move simply because a connection tests successfully.

## 14. API surface

Prefix endpoints with `/api/v1`. Generate TypeScript types from FastAPI's OpenAPI schema.

| Area | Representative endpoints |
| --- | --- |
| Setup | GET /setup/status, GET /setup/providers, POST /setup/database/test, POST /setup/initialize, GET /setup/operations/{id}, POST /setup/owner, POST /setup/complete |
| Auth | POST /auth/login, POST /auth/logout, GET /auth/me |
| Projects | GET/POST /projects, GET/PATCH/DELETE /projects/{id} |
| Connections | GET/POST /connections, PATCH/DELETE /connections/{id}, POST /connections/{id}/test |
| Models | GET /connections/{id}/models |
| Chat | POST /conversations, GET /conversations/{id}/messages, POST /conversations/{id}/generate, POST /generations/{id}/cancel |
| Vectors | GET/POST /vector-connections/{id}/collections, GET /vector-connections/{id}/collections/{name}/points, POST /vector-connections/{id}/collections/{name}/search |
| Vector edits | POST /vector-connections/{id}/collections/{name}/points/upsert, PATCH /vector-connections/{id}/collections/{name}/points/{pointId}, POST /vector-connections/{id}/collections/{name}/points/delete |
| Knowledge | GET/POST /knowledge, POST /knowledge/{id}/documents, POST /knowledge/{id}/search, POST /documents/{id}/reindex, DELETE /documents/{id} |
| Training | POST /datasets, POST /datasets/{id}/validate, POST /training/jobs, POST /training/jobs/{id}/cancel, GET /training/jobs/{id}/artifacts |
| Runners | GET /runners, POST /runners/enrollment, POST /runner/heartbeat, POST /runner/jobs/claim, POST /runner/jobs/{id}/events |
| Workflows | GET/POST /workflows, POST /workflows/{id}/versions, POST /workflows/{id}/validate, POST /workflows/{id}/runs |
| Jobs | GET /jobs/{id}, GET /jobs/{id}/events, POST /jobs/{id}/cancel |

Create/write requests that launch jobs accept an idempotency key. Use structured errors containing code, readable message, request ID, and retryability. Do not return upstream secrets or stack traces. Arbitrary external collection names and IDs require safe encoding and strict adapter validation.

## 15. Background execution and reliability

Do not run parsing, large embedding batches, training, or complete workflow execution inside HTTP request handlers. Persist jobs before enqueueing; use a dispatch-pending marker and reconciliation process to recover a failed enqueue. Queue delivery is at-least-once: workers must use leases, conditional state changes, and idempotent writes.

Record progress and timestamps independently of transient queue messages. Set connection timeouts, bounded retries with backoff, upload limits, provider concurrency limits, and disk quotas. Use safe cancellation and cleanup. Recover abandoned ingestion/workflow leases; do not restart an uncertain remote training process without checking the runner.

## 16. Repository layout

```text
modeldock/
  apps/web/                 Next.js frontend
  services/api/             FastAPI modular monolith and shared Python domain package
  services/api/modules/     Setup, auth, projects, models, chat, knowledge, vectors, training, workflows
  services/api/integrations/langchain/ Wrapped LangChain components
  services/worker/          Queue workers and reconciliation
  services/runner/          Training runner and engine wrapper
  packages/contracts/      Generated client types and workflow schema
  services/api/adapters/    Model, vector, file, and training interfaces
  services/api/repositories/ Provider-neutral persistence and database adapters
  infra/                   Compose, proxy, environment examples
  tests/                   Integration fixtures and end-to-end scenarios
  docs/                    Reference notes and operating instructions
  implementation.md
```

## 17. Deployment profiles

Local application: launch the self-hosted stack on the user’s machine, open its loopback URL, and complete database/owner setup. Use SQLite in a persistent mounted data directory by default; no external application database service or cloud account is needed. Other local services such as the queue and workers are bundled in Compose; all six feature areas retain their own resource prerequisites. This is a local browser application, not a native desktop binary.

Development/server: Docker Compose for web, API, worker, and RabbitMQ, with optional PostgreSQL, DynamoDB Local (development only), Qdrant, and Ollama profiles. Existing external databases can be configured through setup. Training runner deploys separately where training hardware exists.

Production: an existing host with a TLS reverse proxy, persistent uploads/artifacts, private worker/queue networks, the selected database adapter configured through setup with credentials stored server-side, and private connectivity to owned services. Publish only the web entry point. Do not put inference/training workloads on ephemeral request-only hosting.

Back up metadata and persistent files together; keep encryption keys in a separate secure backup. Restore tests must verify credentials can be decrypted and documents/manifests remain consistent. Display unavailable downstream services without making the whole application unusable.

## 18. Implementation phases and acceptance criteria

| Phase | Deliverable | Acceptance criteria |
| --- | --- | --- |
| 0: Foundation | Monorepo, design shell, database adapters, setup wizard, schema initialization, owner creation and login | Fresh local install initializes SQLite through UI; PostgreSQL/DynamoDB adapters pass their supported-profile checks; retries do not duplicate users/tables; configured restart opens login; unavailable database opens recovery |
| 1: Models and chat | Connection forms, Ollama/compatible adapters, streamed chat | Both protocols can be tested; messages persist; stop/error states work; keys never appear in browser responses |
| 2: Vector Explorer | Qdrant connection, read/write modes, collections and point operations | Existing user collection can be browsed and searched; dimension/mapping errors are clear; read-only prevents mutations |
| 3: Knowledge | Upload, extraction, chunk preview, embeddings, retrieval, citations | A document answers a test question with a valid citation; retry creates no duplicates; removal touches only tracked points |
| 4: Training | Dataset validation, runner pairing, real LoRA job, logs and artifacts | Supported model trains on owned hardware; cancel/failure work; exported manifest identifies the exact run |
| 5: Workflows | Typed canvas, templates, executor, traces | Ingestion and RAG templates execute end to end; invalid graphs fail before running; saved versions reproduce settings |
| 6: Release | Deployment, restore procedure, security and reliability checks | All six areas work together; restart recovery is verified; local and server setup, migrations, and storage recovery work across advertised providers |

Do not assign calendar estimates until available development time and training hardware are known. Start each phase with one working path, then add error recovery and polish before expanding its breadth.

### Next milestone: complete Phase 4 training

- [x] Add a run inspector to Training. Show the dataset and job state, refresh active runs, and surface recent logs, available metrics, and adapter filenames.
- [ ] Validate the local CUDA preset on an approved Qwen2-family model. Queue a real run from a saved dataset, confirm progress against LlamaFactory output, and verify both successful completion and cancellation.
- [ ] Write a verifiable artifact manifest with the dataset ID, base weights identity, configuration, runner version, and adapter checksums.
- [ ] Add scoped remote runner pairing and verify reconnect and interrupted-job recovery before moving to Phase 5 workflow execution hardening.

## 19. Verification

- Integration: actual Ollama and one compatible inference server; Qdrant; application repository contract tests against SQLite, PostgreSQL, and DynamoDB Local. Use a separate non-destructive AWS smoke check if the optional managed profile is selected.
- Setup: empty install, database configured without users, invalid credentials, absent database, missing DDL/table permissions, read-only disk, concurrent setup attempts, interrupted migrations, setup-lock expiry, owner creation retry, restart persistence, and recovery without resetting existing users.
- Provider parity: atomic job claiming, message pagination, session expiration, migrations, backup/restore, and idempotent writes pass against every advertised adapter.
- Authorization: no anonymous access, no cross-project resource confusion, expired sessions rejected, CSRF protections verified, secrets redacted.
- Networking: unreachable laptop, denied destination, DNS/redirect policy, malformed base URL, provider timeout, interrupted streams.
- RAG: known-answer and missing-context fixtures, citation-to-chunk mapping, parser failures, duplicate uploads, mismatched embedding identity, partial upsert/reindex recovery.
- Vectors: pagination, named-vector mapping, read-only enforcement, point edits/deletes, unrelated records survive document/project deletion.
- Training: dataset schema failures, unsupported hardware, a real small-model smoke run, cancellation acknowledgement, runner disconnect, artifact integrity. Hardware-dependent tests are explicitly marked unavailable rather than reported as passed.
- Workflows: typed edges, cycle detection, immutable version binding, idempotent vector writes, run trace, time limits, cancellation.
- Reliability: worker crash/restart, missed enqueue reconciliation, expired leases, duplicate queue deliveries, disk-full handling, backup/restore.
- UI: keyboard navigation, labeled inputs, readable errors, narrow-screen chat, and no false success states.

## 20. Decisions still needed before their implementation stage

These do not block the foundation and initial chat work:

1. Which machine hosts the application, and how will it connect privately to your laptop/LAN?
2. No fixed database decision is required: users select supported storage during setup. SQLite is the proposed local default; optional managed storage must disclose possible charges.
3. What training GPU, VRAM, operating system, and disk space are available? This determines the supported training preset.
4. What external vector database will you connect first? This plan proposes Qdrant for the first working adapter.

## 21. Definition of done

Version 1 is complete when a fresh local or server installation guides the user through database selection, connection checks, automatic table/index initialization and owner creation with accurate progress, persists setup across restarts, and the owner can securely log in, connect an owned model server, chat with it, connect an external vector database, inspect and manage its data, ingest documents and ask cited questions, run a real supported fine-tuning job on owned compute, and build/run the supplied visual workflows from one consistent interface. A feature shown only as a static screen, simulated progress, or a link to another application's UI does not satisfy this definition.


## 22. First-run database and account setup

### Startup detection and routing

The backend must start its minimal health and setup routes without a database. Do not make importing FastAPI or rendering the setup page depend on a successful database connection. Read bootstrap settings from a persistent server-side configuration file, separate from the selected database, so the application can discover how to connect before users exist.

| Detected state | Frontend behavior |
| --- | --- |
| No database configuration | Open /setup with Welcome and database selection |
| Configuration exists, connection fails | Show recovery with retry and safe connection correction; never assume the instance is empty |
| Database reachable, ModelDock schema absent | Offer initialization with a clear summary of resources to create |
| Partial initialization / pending migration | Show resumable operation status and the failed step |
| Schema ready, no owner | Resume Create your account with protected bootstrap access |
| Schema ready, owner exists | Open login; never offer anonymous owner replacement |
| Schema incompatible/newer than app | Show compatibility/recovery guidance; refuse destructive downgrade |

The no-user check must be based on a successful, authoritative database query. Network or permission failures must never be interpreted as zero users.

### Guided steps

1. **Choose storage.** Recommend Local database (SQLite), with PostgreSQL and DynamoDB under Other databases. Explain application storage versus separately configured vector connections. Keep advanced options collapsed.
2. **Configure and test.** Show provider-specific fields, local-path defaults, credential method and TLS settings. Validate connection, file permissions or table-creation permissions, schema/version compatibility, and persistent storage availability. Return specific errors without exposing credentials. A connection test is non-destructive; initialization is a separate explicit action.
3. **Initialize database.** After the user selects Set up database, create only ModelDock-owned tables, indexes, and migration records in the background. Poll or stream progress from a bootstrap operation store that works before application tables exist. Do not require the normal database-backed job queue for this operation. Checkpoint each completed step and acquire an installation-wide setup/migration lock.
4. **Create account.** Ask for username, display name, password, and password confirmation. Validate and hash server-side. Create the owner atomically using a unique identity and a setup guard. Do not supply default passwords or put passwords in logs/configuration files.
5. **Finish.** Persist completion, invalidate bootstrap credentials, establish the owner session or route to login, and offer Connect a model. Leave vector connections and training runner setup optional for entering the application.

### Frontend progress and messages

| Step/state | Example message | Action |
| --- | --- | --- |
| Testing | Checking your database connection… | Wait / cancel test |
| Connected | Connection successful. Ready to create ModelDock tables. | Set up database |
| Initializing | Creating users and sessions tables… | Show step progress |
| Initializing | Creating project, conversation, and job indexes… | Show completed/pending steps |
| Ready | Database setup completed. Create your account to continue. | Create account |
| Permission denied | Connected, but this account cannot create the required tables. | Review credentials / retry |
| Local path failure | ModelDock cannot write to the selected data folder. | Choose folder / fix permissions |
| Interrupted | Setup stopped at [step]. Completed steps have been saved. | Resume setup |
| Existing installation | This database already contains a ModelDock account. Sign in to continue. | Sign in |
| Complete | Your account is ready. Welcome to ModelDock. | Open Playground |

Use actual step status, not a timer-based fake percentage. Detail drawers may show sanitized technical errors and a request ID. Retrying keeps valid inputs, never echoes saved passwords, and never drops existing tables. The initialization manifest records only ModelDock-owned resources; any cleanup must be explicit and scoped to newly created resources.

### Bootstrap persistence and access

Store provider type, connection settings, installation ID, and setup progress atomically under a mounted configuration directory. Encrypt stored database passwords with a key outside the application database, restrict filesystem permissions, and support environment-based secret references. A read-only configuration mount must produce a clear setup error rather than silently losing configuration after restart. Workers read the same effective configuration after setup; do not require hand-editing .env for ordinary database choices.

On loopback-only installations, allow the local setup flow. Remote first-run setup requires possession of a one-time setup token generated by the instance and available to the operator, so the first random visitor cannot claim it. Show a single field for this token; database and account settings remain in the UI. Enforce origin checks, rate limits, token expiry, and cross-process setup locking. Never expose credential-bearing configuration through GET /setup/status.

After completion, setup mutation routes are disabled. Database settings move under authenticated Settings > Application storage; connection repair while login is unavailable requires operator recovery access, not an anonymous reset endpoint. Losing database reachability never clears installation identity or unlocks account creation automatically.

### Provisioning, migrations, and local persistence

Use versioned, repeatable migrations appropriate to each provider. SQL adapters create users and other application tables through migrations; DynamoDB provisions the adapter's tables/indexes and waits for usable status. Report each resource accurately. A standalone database server or cloud account is not created by supplying its address. Explain missing prerequisites in the UI and offer the bundled local SQLite choice.

Application restarts reopen the saved database and use existing users. Pending migrations run under a lock with visible maintenance status; destructive migrations require backup and explicit maintenance action. Local SQLite resides in a durable volume outside ephemeral container layers. Keep uploads, configuration, encryption keys, and database backups consistent. Local sign-in uses the locally running backend and its selected database; visiting a remotely hosted URL does not automatically store application data in the browser or on the visitor's PC.


## 23. Backend architecture and ownership

Keep one modular FastAPI backend rather than one service per feature. Modules: setup, auth/users, projects, application storage, connections/models, chat, knowledge/RAG, vector explorer, training, workflows, and jobs. Each module separates routes, request/response schemas, services, and repositories/adapters. Modules call service interfaces, not another module's internal tables.

FastAPI owns login/session behavior, setup and migrations, application persistence, provider credentials, connection testing, chat/RAG APIs, job dispatch, and workflow validation. Next.js owns presentation, navigation, forms, server rendering, and development API forwarding. Do not duplicate business APIs, database adapters, authentication, or training orchestration in Next.js route handlers or Server Actions. Next.js server-side rendering may call FastAPI through a configured internal URL and forward the authenticated session securely.

API and workers import the same installable Python domain package, adapter registry, schemas, and persistence contracts. Build them from one pinned backend source/release and select separate entrypoints for API and worker. Queue messages carry job/resource IDs, not serialized Python objects or database connections. The training runner has its own constrained API contract and dependencies because it can run on another machine.

All internal modules share the selected application database through the repositories. A change to that provider is coordinated across API and workers; avoid different effective configurations. Use explicit transactions and job state boundaries rather than distributed transactions.

Extract a module into an independently deployed service only when measured resource, security, or release requirements justify it. Separate frontend and worker processes do not require a microservice architecture.

## 24. One-command local startup and one browser URL

Next.js and FastAPI remain separate processes. They listen on different internal ports; a single public listener forwards requests by path.

| Mode | Browser URL / route | Destination |
| --- | --- | --- |
| Development | http://localhost:3000/ | Next.js development server |
| Development | http://localhost:3000/api/v1/* | Next.js rewrite to FastAPI at http://127.0.0.1:8000/api/v1/* |
| Local Compose | http://localhost:8080/ | Caddy forwards to web:3000 |
| Local Compose | http://localhost:8080/api/v1/* | Caddy forwards to api:8000, preserving /api/v1 |
| Server deployment | https://configured-host/ and /api/v1/* | Caddy terminates TLS and forwards to the same internal services |

Use relative browser fetch URLs such as /api/v1/projects. Keep backend target configuration server-side. Development rewrites use a server-only API_INTERNAL_URL; production proxy routing uses container service DNS rather than localhost. No browser-facing hardcoded port 8000 and no routine cross-origin CORS setup are required.

Reserve /api/v1/* for FastAPI and keep UI routes such as /setup distinct from API routes /api/v1/setup/*. Proxy setup endpoints even before the application database exists. Backend health/readiness endpoints are available internally; the UI reports incomplete setup rather than treating it as an unreachable backend.

### Planned commands

- After documented Node/Python dependency installation and local service prerequisites, root `npm run dev` starts Next.js and FastAPI together using concurrently and a cross-platform Python launcher. The launcher resolves the managed virtual environment without assuming Unix-only activation commands.
- The development command also starts or connects to the worker and required queue dependency through documented scripts/Compose service startup. Report each process's readiness and stop owned child processes together on exit. A standalone frontend/API-only development mode must label background-dependent features unavailable.
- For the normal self-hosted installation, `docker compose up -d` starts Caddy, web, API, worker, RabbitMQ, and the configured optional database services. Published images should make this a practical one-command launch after Docker installation. Source contributors may use `docker compose up --build -d`.
- Publish only the proxy port, bound to loopback by default for local installs. Backend, queue and database ports remain private unless an explicit development profile exposes them.
- Provide health checks and bounded startup retries. Do not require database readiness for the setup shell; worker job consumption waits until setup is complete. Missing model/vector/training services must not block login or setup.
- A remote training runner starts on its own hardware and pairs separately. The local app command cannot start a process on another machine automatically.

Configure proxy timeouts and streaming so token responses and progress arrive incrementally; verify uploads, cancellation, cookies, request limits, and error handling through the actual public route. Do not buffer an entire answer before returning it. Verify browser-facing Origin/Host and forwarded headers through trusted proxy settings; never trust arbitrary client-supplied forwarding headers.

Reference: [Next.js rewrites](https://nextjs.org/docs/app/api-reference/config/next-config-js/rewrites).

## 25. Selective LangChain integration

Use LangChain as a backend library, not a separate server or mandatory paid platform. The confirmed scope is document loading/splitting, embeddings, retrieval, prompt composition, and RAG generation. LangChain alone does not improve answer quality; evaluate parsing, retrieval, source attribution, and answers with representative documents.

| Feature | Implementation boundary |
| --- | --- |
| Approved document formats | Wrapped LangChain loaders plus required local parser libraries; preserve page/source metadata |
| Chunking | Configured text splitters; record algorithm, units, overlap, and version |
| Ollama model/embeddings | langchain-ollama where suitable behind ModelDock interfaces |
| Compatible model/embeddings | langchain-openai where compatible; direct adapter fallback for unsupported protocol behavior |
| RAG vector retrieval | langchain-qdrant or a wrapped native retriever with explicit field/named-vector mappings |
| Answer composition | Explicit retrieval/prompt/model composition, normalized streaming and source mapping |
| Collection browsing, creation, edits and deletes | Native vector SDKs, e.g. qdrant-client; no reliance on a generic retriever for administration |
| Auth, setup, metadata and migrations | FastAPI services and provider-neutral application repositories |
| Fine-tuning | LlamaFactory training runner; no inference-chain training abstraction |
| Visual workflow execution | ModelDock executor calls shared RAG services; React Flow remains the editor |

Select only needed packages: langchain-core, langchain-text-splitters, langchain-ollama, langchain-openai, langchain-qdrant, and selected community loader dependencies where necessary. Verify exact package compatibility and lock versions at implementation time. Do not install every integration or depend on obsolete import paths copied from older tutorials.

Keep LangChain objects inside integrations/langchain. Public APIs, workflow JSON, stored documents and job payloads use ModelDock-owned schemas so the library can be upgraded or replaced. Preserve deterministic chunk/point IDs and ingestion manifests rather than allowing an integration's default IDs to defeat retries or cleanup. Existing externally owned collections must not be recreated or assigned an assumed payload format by a convenience initializer.

All integrations must obey the same credential handling, network restrictions, timeouts, resource limits, TLS policy, and cancellation behavior as native adapters. Wrapping a provider must not bypass destination validation. If an integration cannot apply a required safety/control setting, use the direct adapter for that operation. Disable optional external tracing/telemetry by default; LangSmith and other hosted products are not required. Do not send document contents or credentials to a third-party tracing service implicitly.

Normalize chat roles, response deltas, usage, retrieval results, metadata, errors, and source identifiers at the adapter boundary. ModelDock owns context budgeting, citation validation, empty-context behavior, persistence, and job progress. A callback or library trace is not the canonical job status store.

LangGraph is deferred. Reconsider it only when workflows require persisted agent state, complex branching, resumable agent execution or human approval. Existing version 1 DAG workflows do not require it.

### Additional acceptance checks

- Root development command starts required processes and reports failures clearly; Compose starts a fresh local installation with setup available before database initialization.
- One browser origin handles login, setup, uploads, chat streaming, job progress and cancellation; internal services are not accidentally published.
- Direct model chat, guided RAG and equivalent workflow nodes return consistent normalized output and source metadata.
- LangChain integration tests cover existing Qdrant mappings, named vectors, embedding mismatches, deterministic IDs, provider errors and timeouts; no hidden paid service is needed.
- API and worker entrypoints use the same backend code and selected storage provider. Business logic does not appear twice in Next.js and FastAPI.

References: [LangChain document loaders](https://docs.langchain.com/oss/python/integrations/document_loaders), [LangChain integration packages](https://reference.langchain.com/python/integrations/overview), and [Next.js rewrites](https://nextjs.org/docs/app/api-reference/config/next-config-js/rewrites).
