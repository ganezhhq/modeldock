"use client";
import { useEffect, useState } from "react";
import {
  Background,
  Controls,
  ReactFlow,
  useNodesState,
  useEdgesState,
  addEdge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  BookOpen,
  FileJson,
  FileText,
  GitBranch,
  Play,
  Save,
  Upload,
} from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";

type Service = { id: string; name: string; protocol: string };
type Asset = { id: string; name: string; count: number };
type Index = { id: string; model: string; state: string };
type Source = { text: string; page: number; chunk: number };
type Saved = { id: string; workflow: string; version: number; name: string };
async function api(path: string, body?: object | FormData) {
  const multipart = body instanceof FormData;
  const response = await fetch("/api/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: multipart
      ? { "X-ModelDock-Request": "1" }
      : { "Content-Type": "application/json", "X-ModelDock-Request": "1" },
    body: multipart ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Request failed.");
  return data;
}
function useRequest() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}
function ServiceSelect({
  label,
  items,
  value,
  change,
}: {
  label: string;
  items: Service[];
  value: string;
  change: (id: string) => void;
}) {
  return (
    <label className="field">
      {label}
      <Select required value={value} onValueChange={change}>
        <SelectTrigger className="w-full" aria-label={label}>
          <SelectValue
            placeholder={
              items.length ? "Select service" : "No services available"
            }
          />
        </SelectTrigger>
        <SelectContent>
          {items.map((service) => (
            <SelectItem key={service.id} value={service.id}>
              {service.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
type DatasetSplit = { config: string; split: string };
const preferredColumns = {
  instruction: ["instruction", "prompt", "question"],
  output: ["output", "response", "answer", "completion"],
  input: ["input", "context"],
};

function HuggingFaceImport({
  onImported,
}: {
  onImported: (id: string) => Promise<void>;
}) {
  const [url, setUrl] = useState("");
  const [splits, setSplits] = useState<DatasetSplit[]>([]);
  const [selected, setSelected] = useState("");
  const [columns, setColumns] = useState<string[]>([]);
  const [mapping, setMapping] = useState({
    instruction: "",
    output: "",
    input: "",
  });
  const [count, setCount] = useState(100);
  const { busy, error, run } = useRequest();

  async function chooseSplit(items: DatasetSplit[], index: number) {
    setSelected(String(index));
    setColumns([]);
    const result = await api("training/huggingface/columns", {
      url,
      ...items[index],
    });
    const fields: string[] = result.columns;
    setColumns(fields);
    const preferred = (key: keyof typeof preferredColumns) =>
      preferredColumns[key].find((label) => fields.includes(label)) || "";
    setMapping({
      instruction: preferred("instruction"),
      output: preferred("output"),
      input: preferred("input"),
    });
  }

  return (
    <details className="mb-4 rounded-xl border bg-background p-4">
      <summary className="font-medium">Import from Hugging Face</summary>
      <form
        className="mt-3"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            setSplits([]);
            setSelected("");
            setColumns([]);
            const { splits: items } = await api("training/huggingface/splits", {
              url,
            });
            setSplits(items);
            const train = (items as DatasetSplit[]).findIndex(
              (item) => item.split === "train",
            );
            await chooseSplit(items, Math.max(0, train));
          });
        }}
      >
        <div className="fields">
          <label className="field">
            Public dataset URL
            <Input
              type="url"
              required
              maxLength={1000}
              placeholder="https://huggingface.co/datasets/owner/name"
              value={url}
              disabled={busy}
              onChange={(event) => {
                setUrl(event.target.value);
                setSplits([]);
                setSelected("");
                setColumns([]);
              }}
            />
          </label>
          <Button variant="outline" disabled={busy || !url} className="mb-3">
            Load dataset
          </Button>
        </div>
      </form>
      {splits.length > 0 && (
        <form
          aria-busy={busy}
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const result = await api("training/huggingface/import", {
                url,
                ...splits[Number(selected)],
                count,
                ...mapping,
              });
              await onImported(result.id);
            });
          }}
        >
          <div className="fields">
            <label className="field">
              Configuration and split
              <select
                value={selected}
                disabled={busy}
                onChange={(event) =>
                  void run(() =>
                    chooseSplit(splits, Number(event.target.value)),
                  )
                }
              >
                {splits.map((item, index) => (
                  <option value={index} key={JSON.stringify(item)}>
                    {item.config} / {item.split}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Maximum rows
              <Input
                type="number"
                required
                min={2}
                max={1000}
                value={count}
                onChange={(event) => setCount(event.target.valueAsNumber || 0)}
              />
            </label>
          </div>
          {columns.length < 2 && !busy && !error && (
            <p className="text-sm text-muted-foreground">
              Choose a split with at least two text columns.
            </p>
          )}
          {columns.length >= 2 && (
            <div className="fields">
              {(["instruction", "output", "input"] as const).map((key) => (
                <label className="field capitalize" key={key}>
                  {key} column {key === "input" && "(optional)"}
                  <select
                    value={mapping[key]}
                    required={key !== "input"}
                    disabled={busy}
                    onChange={(event) =>
                      setMapping({ ...mapping, [key]: event.target.value })
                    }
                  >
                    <option value="">
                      {key === "input" ? "None" : "Select column"}
                    </option>
                    {columns.map((column) => (
                      <option key={column}>{column}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}
          <Button
            disabled={
              busy ||
              !mapping.instruction ||
              !mapping.output ||
              columns.length < 2
            }
          >
            <Upload />
            Import dataset
          </Button>
        </form>
      )}
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Reading dataset…
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2">
          {error}
        </p>
      )}
    </details>
  );
}

export function Library({
  training,
  services,
}: {
  training: boolean;
  services: Service[];
}) {
  const area = training ? "training" : "knowledge";
  const [assets, setAssets] = useState<Asset[]>([]),
    [asset, setAsset] = useState<Asset>(),
    [samples, setSamples] = useState<Record<string, string | number>[]>([]);
  const [indexes, setIndexes] = useState<Index[]>([]),
    [index, setIndex] = useState(""),
    [vector, setVector] = useState(""),
    [embedding, setEmbedding] = useState(""),
    [embedModel, setEmbedModel] = useState(""),
    [model, setModel] = useState(""),
    [inference, setInference] = useState("");
  const [question, setQuestion] = useState(""),
    [answer, setAnswer] = useState(""),
    [sources, setSources] = useState<Source[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run } = useRequest();
  async function detail(a: Asset) {
    setAsset(a);
    setAnswer("");
    setSources([]);
    setSamples((await api("library/" + area + "/" + a.id)).samples);
    if (!training) {
      const items = await api("indexes/" + a.id);
      setIndexes(items);
      setIndex(items.find((x: Index) => x.state === "ready")?.id || "");
    }
  }
  useEffect(() => {
    void run(async () => setAssets(await api("library/" + area)));
  }, [area]);
  async function selectSavedDataset(id: string) {
    const items: Asset[] = await api("library/" + area);
    setAssets(items);
    const imported = items.find((item) => item.id === id);
    if (imported) await detail(imported);
  }
  const providers = services.filter((s) => s.protocol !== "qdrant");
  return (
    <section className="resource">
      <div className="panelhead">
        {training ? <FileJson size={16} /> : <BookOpen size={16} />}
        <b>{training ? "Training datasets" : "Documents"}</b>
        <span>{assets.length}</span>
      </div>
      <div className="configbody">
        <form
          className="upload"
          onSubmit={(e) => {
            e.preventDefault();
            if (file)
              void run(async () => {
                const data = new FormData();
                data.append("file", file);
                const added = await api("library/" + area, data);
                await selectSavedDataset(added.id);
              });
          }}
        >
          <label className="field">
            {training
              ? "Instruction dataset (.jsonl)"
              : "Document (.pdf, .txt, .md, .docx)"}
            <Input
              type="file"
              required
              accept={training ? ".jsonl" : ".pdf,.txt,.md,.docx"}
              onChange={(e) => setFile(e.target.files?.[0] || null)}
            />
          </label>
          <Button disabled={busy || !file}>
            <Upload />
            {training ? "Validate dataset" : "Upload document"}
          </Button>
        </form>
        {training && <HuggingFaceImport onImported={selectSavedDataset} />}
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {!busy && !error && assets.length === 0 && (
          <div className="emptyresource">
            <FileText aria-hidden="true" />
            <h2>{training ? "No datasets yet" : "No documents yet"}</h2>
          </div>
        )}
        {assets.map((a) => (
          <button
            className={"asset " + (asset?.id === a.id ? "chosen" : "")}
            key={a.id}
            disabled={busy}
            onClick={() => run(() => detail(a))}
          >
            <FileText size={17} />
            <b>{a.name}</b>
            <small>
              {a.count} {training ? "examples" : "chunks"}
            </small>
          </button>
        ))}
        {asset && (
          <>
            <h3 className="subhead">
              {training ? "Dataset preview" : "Chunk preview"}
            </h3>
            <div className="samples">
              {samples.map((r, i) => (
                <details key={i}>
                  <summary>
                    {training
                      ? "Example " + (i + 1)
                      : "Chunk " + i + " · page " + r.page}
                  </summary>
                  <p>{training ? JSON.stringify(r, null, 2) : r.text}</p>
                </details>
              ))}
            </div>
            {training ? (
              <TrainingJob dataset={asset.id} />
            ) : (
              <>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      const result = await api("indexes/" + asset.id, {
                        vector,
                        embedding,
                        model: embedModel,
                      });
                      if (result.job) {
                        let state = await api("jobs/" + result.job);
                        while (
                          state.state === "queued" ||
                          state.state === "running"
                        ) {
                          await new Promise((resolve) =>
                            setTimeout(resolve, 1200),
                          );
                          state = await api("jobs/" + result.job);
                        }
                        if (state.state !== "succeeded")
                          throw new Error(state.error || "Index job failed.");
                        result.id = state.index_id;
                      }
                      await detail(asset);
                      setIndex(result.id);
                    });
                  }}
                >
                  <h3 className="subhead">Index document</h3>
                  <div className="fields">
                    <ServiceSelect
                      label="Writable Qdrant connection"
                      items={services.filter((s) => s.protocol === "qdrant")}
                      value={vector}
                      change={setVector}
                    />
                    <ServiceSelect
                      label="Embedding connection"
                      items={providers}
                      value={embedding}
                      change={setEmbedding}
                    />
                    <label className="field">
                      Embedding model
                      <Input
                        required
                        value={embedModel}
                        onChange={(e) => setEmbedModel(e.target.value)}
                      />
                    </label>
                  </div>
                  <Button
                    disabled={busy || !vector || !embedding || !embedModel}
                  >
                    Create document index
                  </Button>
                </form>
                {indexes.length > 0 && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        const r = await api("indexes/" + index + "/ask", {
                          connection: inference,
                          model,
                          text: question,
                        });
                        setAnswer(r.answer);
                        setSources(r.sources);
                      });
                    }}
                  >
                    <h3 className="subhead">Ask this document</h3>
                    <div className="fields">
                      <label className="field">
                        Index
                        <select
                          value={index}
                          onChange={(e) => setIndex(e.target.value)}
                        >
                          <option value="">Select index</option>
                          {indexes.map((i) => (
                            <option
                              key={i.id}
                              value={i.id}
                              disabled={i.state !== "ready"}
                            >
                              {i.model} · {i.state}
                            </option>
                          ))}
                        </select>
                      </label>
                      <ServiceSelect
                        label="Inference connection"
                        items={providers}
                        value={inference}
                        change={setInference}
                      />
                      <label className="field">
                        Model ID
                        <Input
                          required
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                        />
                      </label>
                    </div>
                    <Textarea
                      required
                      placeholder="Ask a question about this document"
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                    />
                    <Button className="mt-3" disabled={busy || !index}>
                      Ask question
                    </Button>
                  </form>
                )}
                {answer && (
                  <article className="result">
                    <p>{answer}</p>
                    {sources.map((s) => (
                      <details key={s.chunk}>
                        <summary>
                          Chunk {s.chunk} · page {s.page}
                        </summary>
                        {s.text}
                      </details>
                    ))}
                  </article>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
type TrainingRun = {
  id: string;
  state: string;
  created: number;
  dataset_name: string | null;
};

type TrainingRunDetail = TrainingRun & {
  log: string;
  truncated: boolean;
  metrics: Record<string, number>;
  artifacts: { name: string; bytes: number }[];
};

const metricLabels: Record<string, string> = {
  current_steps: "Steps completed",
  total_steps: "Total steps",
  loss: "Training loss",
  eval_loss: "Evaluation loss",
  epoch: "Epoch",
  percentage: "Progress (%)",
};

function RunInspector({ id, close }: { id: string; close: () => void }) {
  const [detail, setDetail] = useState<TrainingRunDetail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result: TrainingRunDetail = await api("training/jobs/" + id);
        if (stopped) return;
        setDetail(result);
        setError("");
        if (["queued", "running", "cancel_requested"].includes(result.state)) {
          retry = setTimeout(load, 3000);
        }
      } catch (cause) {
        if (stopped) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load training run.",
        );
        retry = setTimeout(load, 5000);
      }
    }
    void load();
    return () => {
      stopped = true;
      clearTimeout(retry);
    };
  }, [id]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-2xl max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Training run</DialogTitle>
          <DialogDescription>{detail?.dataset_name || id}</DialogDescription>
        </DialogHeader>
        {error && <p role="alert">{error}</p>}
        {!detail && !error && <p role="status">Loading run…</p>}
        {detail && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span
                className="rounded-full bg-muted px-2.5 py-1 capitalize"
                role="status"
              >
                {detail.state.replaceAll("_", " ")}
              </span>
              <span className="text-muted-foreground">
                Submitted {new Date(detail.created * 1000).toLocaleString()}
              </span>
            </div>
            <section aria-label="Training metrics">
              <h3 className="mb-2 font-medium">Metrics</h3>
              {Object.keys(detail.metrics).length ? (
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {Object.entries(detail.metrics).map(([key, value]) => (
                    <div key={key} className="rounded-lg border p-2">
                      <dt className="text-xs text-muted-foreground">
                        {metricLabels[key] || key}
                      </dt>
                      <dd className="font-mono">
                        {Number(value.toPrecision(5))}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No metrics recorded yet.
                </p>
              )}
            </section>
            <section aria-label="Recent training log">
              <h3 className="mb-2 font-medium">Recent log</h3>
              {detail.truncated && (
                <p className="mb-2 text-xs text-muted-foreground">
                  Showing the last 16 KiB.
                </p>
              )}
              {detail.log ? (
                <pre
                  tabIndex={0}
                  aria-label="Training log output"
                  className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted p-3 text-xs"
                >
                  {detail.log}
                </pre>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No log output yet.
                </p>
              )}
            </section>
            {detail.artifacts.length > 0 && (
              <section aria-label="Adapter files">
                <h3 className="mb-2 font-medium">Adapter files</h3>
                <ul>
                  {detail.artifacts.map((artifact) => (
                    <li
                      key={artifact.name}
                      className="flex justify-between gap-2 border-t py-2 text-sm"
                    >
                      <code>{artifact.name}</code>
                      <span className="text-muted-foreground">
                        {Math.ceil(artifact.bytes / 1024).toLocaleString()} KiB
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TrainingJob({ dataset }: { dataset: string }) {
  const [state, setState] = useState<{
    ready: boolean;
    model: string;
    jobs: TrainingRun[];
  } | null>(null);
  const [selected, setSelected] = useState("");
  const { busy, error, run } = useRequest();
  async function refresh() {
    setState(await api("training/runner"));
  }
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api("training/runner");
        if (!stopped) setState(result);
      } catch {
        // Refresh jobs exposes request errors on demand.
      } finally {
        if (!stopped) timer = setTimeout(poll, 5000);
      }
    }
    void run(refresh);
    timer = setTimeout(poll, 5000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [dataset]);
  return (
    <>
      <h3 className="subhead">Supervised LoRA training</h3>
      <p>
        {state?.ready
          ? "Local runner · " + state.model
          : "Configure the local LlamaFactory runner and approved base weights to start training."}
      </p>
      <div className="actions mt-3">
        <Button
          disabled={busy || !state?.ready}
          onClick={() =>
            run(async () => {
              const job = await api("training/jobs", { dataset });
              setSelected(job.id);
              await refresh();
            })
          }
        >
          <Play />
          Start training
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => run(refresh)}>
          Refresh jobs
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {state?.jobs.map((j) => (
        <div className="asset" key={j.id}>
          <div className="min-w-0">
            <b className="block break-words">
              {j.dataset_name || "Training run"}
            </b>
            <code className="text-xs text-muted-foreground">
              {j.id.slice(0, 8)}
            </code>
          </div>
          <small className="capitalize">{j.state.replaceAll("_", " ")}</small>
          <Button variant="ghost" size="sm" onClick={() => setSelected(j.id)}>
            View run
          </Button>
          {["running", "queued"].includes(j.state) && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api("training/jobs/" + j.id + "/cancel", {});
                  await refresh();
                })
              }
            >
              Cancel job
            </Button>
          )}
        </div>
      ))}
      {selected && (
        <RunInspector
          key={selected}
          id={selected}
          close={() => setSelected("")}
        />
      )}
    </>
  );
}
const kinds = ["input", "prompt", "model", "output"];
const initialNodes = kinds.map((id, i) => ({
  id,
  position: { x: i * 180, y: 80 },
  data: { label: id[0].toUpperCase() + id.slice(1) },
}));
const initialEdges = kinds
  .slice(1)
  .map((id, i) => ({ id: "e" + i, source: kinds[i], target: id }));
export function Workflows({ services }: { services: Service[] }) {
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes),
    [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const [saved, setSaved] = useState<Saved[]>([]),
    [id, setId] = useState(""),
    [workflow, setWorkflow] = useState(""),
    [name, setName] = useState("Basic chat"),
    [instruction, setInstruction] = useState("Answer concisely."),
    [connection, setConnection] = useState(""),
    [model, setModel] = useState(""),
    [input, setInput] = useState(""),
    [output, setOutput] = useState("");
  const [template, setTemplate] = useState("chat"),
    [asset, setAsset] = useState(""),
    [vector, setVector] = useState(""),
    [index, setIndex] = useState(""),
    [docs, setDocs] = useState<Asset[]>([]),
    [available, setAvailable] = useState<Index[]>([]),
    [sources, setSources] = useState<Source[]>([]);
  const labels: Record<string, string> = {
    chat: "Basic chat",
    ingest: "Document ingestion",
    rag: "RAG question answering",
  };
  function selectTemplate(value: string) {
    setTemplate(value);
    setWorkflow("");
    setId("");
    setName(labels[value]);
    setOutput("");
    setSources([]);
    const ids =
      value === "chat"
        ? kinds
        : value === "ingest"
          ? ["document", "embedding", "upsert", "output"]
          : ["input", "retrieval", "model", "output"];
    setNodes(
      ids.map((id, i) => ({
        id,
        position: { x: i * 180, y: 80 },
        data: { label: id[0].toUpperCase() + id.slice(1) },
      })),
    );
    setEdges(
      ids
        .slice(1)
        .map((target, i) => ({ id: "e" + i, source: ids[i], target })),
    );
  }
  async function selectAsset(value: string) {
    setAsset(value);
    setIndex("");
    setAvailable(value ? await api("indexes/" + value) : []);
  }
  const { busy, error, run } = useRequest();
  useEffect(() => {
    void run(async () => {
      setSaved(await api("flows"));
      setDocs(await api("library/knowledge"));
    });
  }, []);
  async function load(key: string) {
    const f = await api("flows/" + key);
    setTemplate(f.template || "chat");
    setVector(f.vector || "");
    await selectAsset(f.asset || "");
    setIndex(f.index || "");
    setSources([]);
    setName(f.name);
    setWorkflow(f.workflow);
    setId(key);
    setConnection(f.connection);
    setModel(f.model);
    setInstruction(f.instruction);
    setNodes(
      f.nodes.map((n: { id: string; x: number; y: number }) => ({
        id: n.id,
        position: { x: n.x, y: n.y },
        data: { label: n.id },
      })),
    );
    setEdges(
      f.edges.map(([source, target]: string[], i: number) => ({
        id: "e" + i,
        source,
        target,
      })),
    );
    setOutput("");
  }
  return (
    <section className="resource">
      <div className="panelhead">
        <GitBranch size={16} />
        <b>Workflow editor</b>
      </div>
      <div className="configbody">
        <label className="field">
          Saved workflow
          <select
            value={id}
            disabled={busy}
            onChange={(e) => {
              if (e.target.value) void run(() => load(e.target.value));
              else {
                selectTemplate("chat");
              }
            }}
          >
            <option value="">New workflow</option>
            {saved.map((s) => (
              <option value={s.id} key={s.id}>
                {s.name} · v{s.version}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Template
          <select
            value={template}
            onChange={(e) => selectTemplate(e.target.value)}
          >
            {Object.entries(labels).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={(c) => setEdges((es) => addEdge(c, es))}
            fitView
          >
            <Background />
            <Controls />
          </ReactFlow>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const result = await api("flows", {
                name,
                workflow: workflow || null,
                template,
                asset,
                vector,
                index,
                instruction,
                connection,
                model,
                nodes: nodes.map((n) => ({ id: n.id, ...n.position })),
                edges: edges.map((e) => [e.source, e.target]),
              });
              setSaved(await api("flows"));
              setId(result.id);
              setWorkflow(result.workflow);
              setOutput("");
            });
          }}
        >
          <div className="fields">
            <label className="field">
              Workflow name
              <Input
                value={name}
                required
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <ServiceSelect
              label={
                template === "ingest"
                  ? "Embedding connection"
                  : "Inference connection"
              }
              items={services.filter((s) => s.protocol !== "qdrant")}
              value={connection}
              change={setConnection}
            />
            <label className="field">
              Model ID
              <Input
                value={model}
                required
                onChange={(e) => setModel(e.target.value)}
              />
            </label>
          </div>
          {template === "chat" && (
            <label className="field">
              System prompt
              <Textarea
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
              />
            </label>
          )}
          {template !== "chat" && (
            <label className="field">
              Source document
              <select
                required
                value={asset}
                onChange={(e) => run(() => selectAsset(e.target.value))}
              >
                <option value="">Select document</option>
                {docs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {template === "ingest" && (
            <ServiceSelect
              label="Writable Qdrant target"
              items={services.filter((s) => s.protocol === "qdrant")}
              value={vector}
              change={setVector}
            />
          )}
          {template === "rag" && (
            <label className="field">
              Ready index
              <select
                required
                value={index}
                onChange={(e) => setIndex(e.target.value)}
              >
                <option value="">Select index</option>
                {available
                  .filter((i) => i.state === "ready")
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.model}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <Button disabled={busy}>
            <Save />
            Save version
          </Button>
        </form>
        {id && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const confirmed =
                  template === "ingest" &&
                  window.confirm(
                    "Write document chunks to the Qdrant target saved in this workflow version?",
                  );
                if (template === "ingest" && !confirmed) return;
                const r = await api("flows/" + id + "/run", {
                  text: input || "Index document",
                  confirm_write: confirmed,
                });
                setSources(r.sources || []);
                setOutput(r.output);
              });
            }}
          >
            <h3 className="subhead">Run saved version</h3>
            {template !== "ingest" && (
              <label className="field">
                Input
                <Textarea
                  required
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                />
              </label>
            )}
            <Button disabled={busy}>
              <Play />
              Run workflow
            </Button>
            {output && <p className="result">{output}</p>}
            {sources.map((s) => (
              <details key={s.chunk}>
                <summary>
                  Chunk {s.chunk} · page {s.page}
                </summary>
                {s.text}
              </details>
            ))}
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
export function VectorPoints({
  connection,
  collections,
  canEdit,
  onChange,
}: {
  canEdit: boolean;
  onChange: () => Promise<void>;
  connection: string;
  collections: string[];
}) {
  const [name, setName] = useState(""),
    [raw, setRaw] = useState(""),
    [points, setPoints] = useState<
      { id: string | number; payload: string; score: number | null }[]
    >([]),
    [next, setNext] = useState<string | number | null>(null),
    [schema, setSchema] = useState("");
  const { busy, error, run } = useRequest();
  async function browse(
    collection: string,
    offset: string | number | null = null,
    query = false,
  ) {
    const result = await api("vectors/" + connection + "/points", {
      collection,
      offset,
      vector: query ? JSON.parse(raw) : null,
    });
    setPoints(result.points);
    setNext(result.next);
    setSchema(JSON.stringify(result.schema));
  }
  return (
    <>
      {canEdit && (
        <details>
          <summary>Manage collections and points</summary>
          <VectorEdit
            connection={connection}
            current={name}
            refresh={async () => {
              await onChange();
              setName("");
              setPoints([]);
              setNext(null);
            }}
          />
        </details>
      )}
      <label className="field">
        Collection
        <select
          value={name}
          disabled={busy}
          onChange={(e) => {
            const n = e.target.value;
            setName(n);
            setPoints([]);
            setSchema("");
            setNext(null);
            if (n) void run(() => browse(n));
          }}
        >
          <option value="">Select collection</option>
          {collections.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      {name && (
        <>
          <p>
            Vector configuration <code>{schema}</code>
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => browse(name, null, true));
            }}
          >
            <label className="field">
              Raw query vector
              <Input
                required
                placeholder="[0.1, 0.2, …]"
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
              />
            </label>
            <Button disabled={busy}>Search collection</Button>
          </form>
          <h3 className="subhead">Points</h3>
          {points.map((p) => (
            <details key={p.id}>
              <summary>
                {p.id} {p.score !== null && " · " + p.score}
              </summary>
              <pre>{p.payload}</pre>
            </details>
          ))}
          {!points.length && !busy && <p>No points returned.</p>}
          {next !== null && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => run(() => browse(name, next))}
            >
              Next page
            </Button>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function VectorEdit({
  connection,
  current,
  refresh,
}: {
  connection: string;
  current: string;
  refresh: () => Promise<void>;
}) {
  const [operation, setOperation] = useState("create");
  const { busy, error, run } = useRequest();
  return (
    <form
      key={operation + current}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void run(async () => {
          const collection = String(form.get("collection"));
          const point = String(form.get("point") || "");
          const mutation = {
            operation,
            collection,
            dimension: Number(form.get("dimension") || 384),
            distance: String(form.get("distance") || "Cosine"),
            point: point || null,
            vector: form.get("vector")
              ? JSON.parse(String(form.get("vector")))
              : null,
            payload: form.get("payload")
              ? JSON.parse(String(form.get("payload")))
              : {},
            confirmation: String(form.get("confirmation") || ""),
          };
          await api("vectors/" + connection + "/edit", mutation);
          await refresh();
        });
      }}
    >
      <div className="fields">
        <label className="field">
          Operation
          <select
            value={operation}
            onChange={(e) => setOperation(e.target.value)}
          >
            {Object.entries({
              create: "Create collection",
              upsert: "Upsert point",
              payload: "Update point payload",
              delete_point: "Delete point",
              delete_collection: "Delete collection",
            }).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Collection name
          <Input
            name="collection"
            defaultValue={operation === "create" ? "" : current}
            required
            pattern="[A-Za-z0-9_\-]+"
          />
        </label>
      </div>
      {operation === "create" ? (
        <div className="fields">
          <label className="field">
            Dimension
            <Input
              type="number"
              name="dimension"
              min={1}
              max={65536}
              required
              defaultValue={384}
            />
          </label>
          <label className="field">
            Distance
            <select name="distance">
              {["Cosine", "Dot", "Euclid", "Manhattan"].map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        operation !== "delete_collection" && (
          <label className="field">
            Point ID
            <Input name="point" required />
          </label>
        )
      )}
      {operation === "upsert" && (
        <label className="field">
          Vector (JSON array)
          <Textarea name="vector" required />
        </label>
      )}
      {["upsert", "payload"].includes(operation) && (
        <label className="field">
          Payload (JSON object)
          <Textarea name="payload" defaultValue="{}" required />
        </label>
      )}
      {operation.startsWith("delete") && (
        <label className="field">
          Type the{" "}
          {operation === "delete_point" ? "point ID" : "collection name"} to
          confirm deletion
          <Input required name="confirmation" />
        </label>
      )}
      <Button disabled={busy}>Apply change</Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
