"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUp,
  BookOpen,
  Cable,
  Check,
  CircleDot,
  Cpu,
  Database,
  History,
  Layers3,
  LoaderCircle,
  LogOut,
  Menu,
  Moon,
  Sun,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  MessageSquare,
  Network,
  Plus,
  SlidersHorizontal,
  Square,
  Terminal,
  Waypoints,
  X,
} from "lucide-react";
import { PageHeader } from "./page-header";
import { Library, Workflows, VectorPoints } from "./resources";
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

type Protocol = "ollama" | "compatible" | "qdrant";
type Connection = {
  id: string;
  name: string;
  protocol: Protocol;
  status: string;
  manage_vectors: number;
  url: string;
};
type Message = { role: string; content: string; state: string; model: string };
type Thread = { id: string; title: string };
const destinations = [
  { name: "Playground", icon: Terminal },
  { name: "Knowledge", icon: BookOpen },
  { name: "Vector Explorer", icon: Database },
  { name: "Training", icon: Cpu },
  { name: "Workflows", icon: Waypoints },
  { name: "Connections", icon: Cable },
];
const descriptions: Record<string, string> = {
  Playground: "Chat with the models connected to your workspace.",
  Knowledge: "Index source documents and ask questions with citations.",
  "Vector Explorer":
    "Inspect collections, browse points, and test similarity search.",
  Training: "Prepare datasets and track fine-tuning jobs.",
  Workflows: "Build, version, and run model workflows.",
  Connections: "Manage the model servers and vector databases you use.",
};
const protocols = {
  ollama: "Ollama",
  compatible: "OpenAI-compatible",
  qdrant: "Qdrant",
};
const headers = {
  "Content-Type": "application/json",
  "X-ModelDock-Request": "1",
};
async function request(path: string, body?: object) {
  const response = await fetch("/api/v1/" + path, {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (response.status === 401) {
    location.assign("/login");
    throw new Error("Session expired.");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(result.detail || "The service is unavailable.");
  return result;
}

function Picker({
  label,
  value,
  onChange,
  items,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  items: { id: string; name: string }[];
  placeholder?: string;
}) {
  return (
    <label className="field">
      {label}
      <Select
        value={value || undefined}
        onValueChange={onChange}
        disabled={!items.length}
      >
        <SelectTrigger className="w-full" aria-label={label}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {items.map((i) => (
            <SelectItem key={i.id} value={i.id}>
              {i.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

export function Workspace({
  name,
  logout,
}: {
  name: string;
  logout: () => Promise<void>;
}) {
  const [page, setPage] = useState("Playground"),
    [menu, setMenu] = useState(false),
    [historyOpen, setHistoryOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [dark, setDark] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    setCollapsed(localStorage.getItem("modeldock-sidebar") === "collapsed");
    const darkMode = localStorage.getItem("modeldock-theme") === "dark";
    setDark(darkMode);
    document.documentElement.classList.toggle("dark", darkMode);
    function onShortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuery("");
        setQuickOpen(true);
      }
    }
    window.addEventListener("keydown", onShortcut);
    return () => {
      window.removeEventListener("keydown", onShortcut);
    };
  }, []);
  function toggleTheme() {
    document.documentElement.classList.toggle("dark", !dark);
    localStorage.setItem("modeldock-theme", dark ? "light" : "dark");
    setDark(!dark);
  }
  const [connections, setConnections] = useState<Connection[]>([]),
    [endpoints, setEndpoints] = useState<Record<string, string>>({});
  const [threads, setThreads] = useState<Thread[]>([]),
    [thread, setThread] = useState(""),
    [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState(""),
    [model, setModel] = useState(""),
    [models, setModels] = useState<string[]>([]);
  const [dialog, setDialog] = useState(false),
    [protocol, setProtocol] = useState<Protocol>("ollama"),
    [error, setError] = useState("");
  const [draft, setDraft] = useState(""),
    [system, setSystem] = useState(""),
    [limit, setLimit] = useState(512),
    [temperature, setTemperature] = useState("0.7"),
    [generating, setGenerating] = useState(false),
    [busy, setBusy] = useState(false);
  const [collections, setCollections] = useState<string[]>([]),
    [vector, setVector] = useState("");
  const [inspector, setInspector] = useState(false);
  const active = useRef<AbortController | null>(null),
    finish = useRef<HTMLDivElement>(null);
  const current = connections.find((c) => c.id === selected);
  async function reload() {
    const [list, history] = await Promise.all([
      request("connections"),
      request("conversations"),
    ]);
    setConnections(list.items);
    setEndpoints(list.endpoints);
    setThreads(history);
  }
  async function run(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void run(reload);
    return () => active.current?.abort();
  }, []);
  useEffect(() => {
    finish.current?.scrollIntoView({ block: "nearest" });
  }, [messages]);
  useEffect(() => {
    const follow = () =>
      setPage(
        destinations.find(
          (d) =>
            "/" + d.name.toLowerCase().replaceAll(" ", "-") ===
            location.pathname,
        )?.name || "Playground",
      );
    follow();
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);
  function go(next: string) {
    const path = "/" + next.toLowerCase().replaceAll(" ", "-");
    if (location.pathname !== path) window.history.pushState(null, "", path);
    setPage(next);
    setMenu(false);
    setError("");
  }
  function fresh() {
    setThread("");
    setMessages([]);
    setDraft("");
    setHistoryOpen(false);
    go("Playground");
  }
  async function openThread(id: string) {
    const history = await request("conversations/" + id);
    setMessages(history);
    setThread(id);
    setHistoryOpen(false);
    go("Playground");
  }
  async function test(id: string) {
    try {
      const data = await request("connections/" + id + "/test", {});
      if (connections.find((c) => c.id === id)?.protocol === "qdrant") {
        setVector(id);
        setCollections(data.items);
      } else {
        setSelected(id);
        setModels(data.items);
        setModel(
          data.items.find(
            (id: string) => !/embed|minilm|bge-|nomic/i.test(id),
          ) ||
            data.items[0] ||
            "",
        );
      }
    } finally {
      await reload();
    }
  }
  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    void run(async () => {
      await request("connections", {
        ...fields,
        writable: fields.writable === "on",
        manage_vectors: fields.manage_vectors === "on",
        protocol,
        url: endpoints[protocol],
      });
      await reload();
      setDialog(false);
      go("Connections");
    });
  }
  async function send(e: FormEvent, regenerate = false) {
    e.preventDefault();
    if (
      !selected ||
      !model.trim() ||
      (!regenerate && !draft.trim()) ||
      generating
    )
      return;
    const prompt = regenerate
        ? messages.filter((m) => m.role === "user").at(-1)?.content ||
          "Regenerate"
        : draft.trim(),
      controller = new AbortController();
    active.current = controller;
    setGenerating(true);
    setError("");
    let id = thread;
    try {
      const response = await fetch("/api/v1/chat", {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          connection: selected,
          model,
          prompt,
          regenerate,
          system,
          limit,
          conversation: thread || null,
          temperature: Number(temperature),
        }),
      });
      if (!response.ok || !response.body)
        throw new Error(
          (await response.json()).detail || "Could not start generation.",
        );
      if (!regenerate) setDraft("");
      setMessages((prev) => [
        ...(regenerate
          ? prev.slice(0, -1)
          : [
              ...prev,
              { role: "user", content: prompt, state: "complete", model },
            ]),
        { role: "assistant", content: "", state: "generating", model },
      ]);
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        let end;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const item = JSON.parse(buffer.slice(6, end));
          buffer = buffer.slice(end + 2);
          if (item.conversation) {
            id = item.conversation;
            setThread(id);
          }
          if (item.delta)
            setMessages((prev) =>
              prev.map((m, i) =>
                i === prev.length - 1
                  ? { ...m, content: m.content + item.delta }
                  : m,
              ),
            );
          if (item.error) setError(item.error);
        }
      }
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : "Generation failed.");
    } finally {
      try {
        if (id) setMessages(await request("conversations/" + id));
        await reload();
      } catch {
        setError("Could not reload the conversation.");
      }
      setGenerating(false);
      active.current = null;
    }
  }
  const title =
    threads.find((t) => t.id === thread)?.title || "New conversation";
  const modelItems = connections.filter((c) => c.protocol !== "qdrant");
  const openAdd = (kind: Protocol = "ollama") => {
    setProtocol(kind);
    setError("");
    setDialog(true);
  };
  function renderNavigation(compact = false) {
    return (
      <nav className="flex flex-col gap-4 px-2.5 pb-3" aria-label="Workspace">
        <div className="flex flex-col gap-px">
          {!compact && <p className="nav-label">Workspace</p>}
          {destinations.map(({ name: destination, icon: Icon }) => (
            <button
              type="button"
              className={"side-item " + (compact ? "side-item-compact" : "")}
              key={destination}
              title={compact ? destination : undefined}
              aria-label={destination}
              aria-current={page === destination ? "page" : undefined}
              disabled={generating}
              onClick={() => go(destination)}
            >
              <Icon className="size-4 shrink-0" />
              {!compact && <span>{destination}</span>}
            </button>
          ))}
        </div>
        {!compact && threads.length > 0 && (
          <div className="flex flex-col gap-px">
            <p className="nav-label">Recent conversations</p>
            {threads.slice(0, 5).map((item) => (
              <button
                className="side-item"
                key={item.id}
                title={item.title}
                aria-current={
                  page === "Playground" && item.id === thread
                    ? "true"
                    : undefined
                }
                disabled={generating}
                onClick={() => run(() => openThread(item.id))}
              >
                <MessageSquare className="size-4 shrink-0" />
                <span className="truncate">{item.title}</span>
              </button>
            ))}
          </div>
        )}
      </nav>
    );
  }
  const pageActions =
    page === "Playground" ? (
      <>
        <Button
          variant="outline"
          disabled={generating}
          onClick={() => setHistoryOpen(true)}
        >
          <History />
          History
        </Button>
        <Button disabled={generating} onClick={fresh}>
          <Plus />
          New chat
        </Button>
      </>
    ) : page === "Connections" ? (
      <Button onClick={() => openAdd()}>
        <Plus />
        Add connection
      </Button>
    ) : undefined;
  const tabs = destinations.filter(({ name }) =>
    ["Playground", "Knowledge", "Workflows", "Connections"].includes(name),
  );
  const activeTab = tabs.findIndex((tab) => tab.name === page);
  return (
    <div className="studio">
      <aside className={"rail " + (collapsed ? "rail-collapsed" : "")}>
        <div className="sidebar-card glass">
          <div
            className={"brand-row " + (collapsed ? "brand-row-compact" : "")}
          >
            <div className="brand">
              <span className="brandicon">
                <Layers3 size={16} />
              </span>
              {!collapsed && (
                <div className="leading-tight">
                  <strong>
                    <span className="text-brand">Model</span>Dock
                  </strong>
                  <p>Local workspace</p>
                </div>
              )}
            </div>
          </div>
          <div className="sidebar-scroll">{renderNavigation(collapsed)}</div>
          <div className="sidebar-footer">
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              onClick={() => {
                localStorage.setItem(
                  "modeldock-sidebar",
                  collapsed ? "expanded" : "collapsed",
                );
                setCollapsed(!collapsed);
              }}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </Button>
          </div>
        </div>
      </aside>
      <div className="surface">
        <header className="topbar">
          <div className="min-w-0 leading-tight">
            <span className="block truncate text-[15px] font-semibold tracking-tight">
              {page}
            </span>
            <span className="block text-[11px] text-muted-foreground">
              Workspace
            </span>
          </div>
          <div className="toolbar-actions">
            <button
              className="quick-search"
              aria-label="Search workspace"
              onClick={() => {
                setQuery("");
                setQuickOpen(true);
              }}
            >
              <Search size={14} />
              <span className="hidden sm:inline">Search workspace…</span>
              <kbd>Ctrl K</kbd>
            </button>
            <Button
              size="sm"
              className="h-8"
              aria-label="New conversation"
              disabled={generating}
              onClick={fresh}
            >
              <Plus />
              <span className="hidden sm:inline">New</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Toggle theme"
              onClick={toggleTheme}
            >
              {dark ? <Sun /> : <Moon />}
            </Button>
            <details className="account-menu">
              <summary aria-label="Account" title={name}>
                {name.slice(0, 1).toUpperCase()}
              </summary>
              <div>
                <b className="block truncate">{name}</b>
                <Button
                  variant="ghost"
                  className="w-full justify-start"
                  onClick={() => run(logout)}
                >
                  <LogOut />
                  Sign out
                </Button>
              </div>
            </details>
          </div>
        </header>
        <main className="workspace-content">
          <PageHeader
            title={page}
            description={descriptions[page]}
            actions={pageActions}
          />
          {error && !dialog && (
            <div className="notice" role="alert">
              {error}
              <button aria-label="Dismiss error" onClick={() => setError("")}>
                <X size={14} />
              </button>
            </div>
          )}
          {page === "Playground" ? (
            <div className="playgrid">
              <section className="conversation">
                <div className="panelhead">
                  <MessageSquare size={16} />
                  <b>{title}</b>
                  {thread && (
                    <details className="threadtools">
                      <summary aria-label="Conversation actions">•••</summary>
                      <div>
                        {["Rename", "Delete"].map((action) => (
                          <button
                            key={action}
                            disabled={generating}
                            onClick={() =>
                              run(async () => {
                                const next =
                                  action === "Rename"
                                    ? window.prompt("Conversation name", title)
                                    : null;
                                if (action === "Rename" && !next?.trim())
                                  return;
                                if (
                                  action === "Delete" &&
                                  !window.confirm(
                                    "Delete this conversation and all its messages?",
                                  )
                                )
                                  return;
                                const r = await fetch(
                                  "/api/v1/conversations/" + thread,
                                  {
                                    method:
                                      action === "Rename" ? "PATCH" : "DELETE",
                                    headers,
                                    body: next
                                      ? JSON.stringify({ title: next })
                                      : undefined,
                                  },
                                );
                                if (!r.ok)
                                  throw new Error(
                                    "Could not update conversation.",
                                  );
                                if (action === "Delete") fresh();
                                await reload();
                              })
                            }
                          >
                            {action}
                          </button>
                        ))}
                      </div>
                    </details>
                  )}
                  <button
                    className="inspecttoggle"
                    onClick={() => setInspector(!inspector)}
                    aria-label="Toggle configuration"
                    aria-expanded={inspector}
                    aria-controls="chat-configuration"
                  >
                    <SlidersHorizontal size={17} />
                  </button>
                </div>
                <div className="transcript">
                  {messages.length ? (
                    messages.map((m, i) => (
                      <article
                        className={
                          "message " +
                          (m.role === "user"
                            ? "message-user"
                            : "message-assistant")
                        }
                        key={i}
                      >
                        <div className="message-icon" aria-hidden="true">
                          {m.role === "user" ? (
                            name.slice(0, 1).toUpperCase()
                          ) : (
                            <Layers3 size={15} />
                          )}
                        </div>
                        <div className="message-body">
                          <b>{m.role === "user" ? name : m.model}</b>
                          {m.content && <p>{m.content}</p>}
                          {m.state !== "complete" && (
                            <small>
                              {m.state === "generating"
                                ? "Generating…"
                                : "Response interrupted"}
                            </small>
                          )}
                        </div>
                      </article>
                    ))
                  ) : (
                    <div className="emptychat">
                      <div className="empty-symbol" aria-hidden="true">
                        <Terminal size={25} />
                      </div>
                      <h2>
                        {model.trim()
                          ? "Start a conversation"
                          : modelItems.length
                            ? "Select a model"
                            : "Connect your first model"}
                      </h2>
                      <p>
                        {model.trim()
                          ? "Write a message below to send it to your selected model."
                          : modelItems.length
                            ? "Choose a connection and model in Configuration to start chatting."
                            : "Add an Ollama or OpenAI-compatible endpoint to start chatting."}
                      </p>
                      {!modelItems.length && (
                        <Button variant="outline" onClick={() => openAdd()}>
                          <Cable />
                          Add connection
                        </Button>
                      )}
                    </div>
                  )}
                  {messages.length > 0 && selected && model && !generating && (
                    <Button
                      variant="ghost"
                      className="self-start ml-4"
                      onClick={(e) => void send(e, true)}
                    >
                      Regenerate reply
                    </Button>
                  )}
                  <div ref={finish} />
                </div>
                <form className="composer" onSubmit={send}>
                  <Textarea
                    aria-label="Message"
                    placeholder="Write a message…"
                    value={draft}
                    maxLength={16000}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault();
                        e.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                  <div>
                    <span>
                      <CircleDot size={13} />
                      {model || "No model selected"}
                    </span>
                    {generating ? (
                      <Button
                        type="button"
                        onClick={() => active.current?.abort()}
                      >
                        <Square />
                        Stop
                      </Button>
                    ) : (
                      <Button
                        size="icon"
                        aria-label="Send message"
                        disabled={!selected || !model.trim() || !draft.trim()}
                      >
                        <ArrowUp />
                      </Button>
                    )}
                  </div>
                </form>
              </section>
              <aside
                id="chat-configuration"
                aria-label="Chat configuration"
                className={"config " + (inspector ? "showconfig" : "")}
              >
                <div className="panelhead">
                  <SlidersHorizontal size={16} />
                  <b>Configuration</b>
                  <Button
                    className="config-close"
                    variant="ghost"
                    size="icon"
                    aria-label="Close configuration"
                    onClick={() => setInspector(false)}
                  >
                    <X />
                  </Button>
                </div>
                <div className="configbody">
                  <h3>Inference</h3>
                  <Picker
                    label="Connection"
                    value={selected}
                    onChange={(v) => {
                      setSelected(v);
                      setModels([]);
                      setModel("");
                      void run(() => test(v));
                    }}
                    items={modelItems}
                    placeholder="Select connection"
                  />
                  {models.length ? (
                    <Picker
                      label="Model"
                      value={model}
                      onChange={setModel}
                      items={models.map((id) => ({ id, name: id }))}
                      placeholder="Select model"
                    />
                  ) : (
                    <label className="field">
                      Model ID
                      <Input
                        value={model}
                        disabled={!current}
                        onChange={(e) => setModel(e.target.value)}
                        placeholder="Enter model ID"
                      />
                    </label>
                  )}
                  <hr />
                  <h3>Generation</h3>
                  <label className="field">
                    Temperature <output>{temperature}</output>
                    <input
                      aria-label="Temperature"
                      type="range"
                      min="0"
                      max="2"
                      step=".1"
                      value={temperature}
                      onChange={(e) => setTemperature(e.target.value)}
                    />
                  </label>
                  <details>
                    <summary>Advanced settings</summary>
                    <label className="field">
                      Output token limit
                      <Input
                        type="number"
                        min="1"
                        max="4096"
                        value={limit}
                        onChange={(e) => setLimit(Number(e.target.value))}
                      />
                    </label>
                    <label className="field">
                      System prompt
                      <Textarea
                        maxLength={4000}
                        value={system}
                        onChange={(e) => setSystem(e.target.value)}
                      />
                    </label>
                  </details>
                </div>
              </aside>
            </div>
          ) : page === "Connections" ? (
            <section className="resource">
              <div className="panelhead">
                <Cable size={17} />
                <b>Registered services</b>
                <span>{connections.length}</span>
              </div>
              {connections.length ? (
                connections.map((c) => (
                  <div className="resourceRow" key={c.id}>
                    <div className="tile">
                      <Network />
                    </div>
                    <div>
                      <b>{c.name}</b>
                      <small>
                        {protocols[c.protocol]} · {c.url}
                      </small>
                    </div>
                    <span
                      className="health"
                      data-health={c.status.toLowerCase()}
                    >
                      {c.status}
                    </span>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => run(() => test(c.id))}
                    >
                      Test
                    </Button>
                    {c.protocol !== "qdrant" && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setSelected(c.id);
                          setModels([]);
                          setModel("");
                          go("Playground");
                          void run(() => test(c.id));
                        }}
                      >
                        Use in chat
                      </Button>
                    )}
                  </div>
                ))
              ) : (
                <div className="emptyresource">
                  <Cable />
                  <h2>No connections yet</h2>
                  <p>Add an Ollama, OpenAI-compatible, or Qdrant endpoint.</p>
                </div>
              )}
            </section>
          ) : page === "Vector Explorer" ? (
            <section className="resource">
              <div className="panelhead">
                <Database size={16} />
                <b>Collections</b>
              </div>
              <div className="configbody">
                <Picker
                  label="Vector database"
                  value={vector}
                  onChange={(v) => {
                    setVector(v);
                    setCollections([]);
                    void run(() => test(v));
                  }}
                  items={connections.filter((c) => c.protocol === "qdrant")}
                  placeholder="Choose a Qdrant connection"
                />
                {!connections.some((c) => c.protocol === "qdrant") && (
                  <Button variant="outline" onClick={() => openAdd("qdrant")}>
                    <Plus />
                    Connect Qdrant
                  </Button>
                )}
                {vector && (
                  <VectorPoints
                    key={vector}
                    connection={vector}
                    canEdit={
                      !!connections.find((c) => c.id === vector)?.manage_vectors
                    }
                    onChange={() => test(vector)}
                    collections={collections}
                  />
                )}
                {vector && !busy && !collections.length && (
                  <p>No collections loaded.</p>
                )}
              </div>
            </section>
          ) : page === "Workflows" ? (
            <Workflows services={connections} />
          ) : (
            <Library
              key={page}
              training={page === "Training"}
              services={connections}
            />
          )}
        </main>
      </div>
      <div className="phone-bar">
        <div className="phone-bar-inner">
          <nav aria-label="Tabs" className="glass-bar phone-tabs">
            {activeTab >= 0 && (
              <span
                aria-hidden
                className="tab-pill"
                style={{ transform: "translateX(" + activeTab * 100 + "%)" }}
              />
            )}
            {tabs.map(({ name: destination, icon: Icon }) => (
              <button
                key={destination}
                aria-current={page === destination ? "page" : undefined}
                disabled={generating}
                onClick={() => go(destination)}
                className="phone-tab"
              >
                <Icon size={22} />
                <span>{destination}</span>
              </button>
            ))}
          </nav>
          <button
            className="glass-bar phone-menu"
            aria-label="Open menu"
            aria-expanded={menu}
            onClick={() => setMenu(true)}
          >
            <Menu size={24} />
          </button>
        </div>
      </div>
      <Dialog open={menu} onOpenChange={setMenu}>
        <DialogContent className="glass-bar !fixed !top-auto !bottom-[76px] !translate-y-0 !rounded-[2rem] max-h-[65dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Menu</DialogTitle>
            <DialogDescription>ModelDock workspace</DialogDescription>
          </DialogHeader>
          {renderNavigation()}
        </DialogContent>
      </Dialog>
      <Dialog open={quickOpen} onOpenChange={setQuickOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Search workspace</DialogTitle>
            <DialogDescription>
              Find a page or saved conversation.
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Filter workspace"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pages and conversations…"
          />
          <div className="grid max-h-[50dvh] overflow-y-auto">
            {destinations
              .filter((item) =>
                item.name.toLowerCase().includes(query.trim().toLowerCase()),
              )
              .map((item) => (
                <Button
                  variant="ghost"
                  className="justify-start"
                  key={item.name}
                  disabled={generating}
                  onClick={() => {
                    go(item.name);
                    setQuickOpen(false);
                  }}
                >
                  <item.icon />
                  {item.name}
                </Button>
              ))}
            {threads
              .filter((item) =>
                item.title.toLowerCase().includes(query.trim().toLowerCase()),
              )
              .map((item) => (
                <Button
                  variant="ghost"
                  className="min-w-0 justify-start"
                  key={item.id}
                  disabled={generating}
                  onClick={() =>
                    run(async () => {
                      await openThread(item.id);
                      setQuickOpen(false);
                    })
                  }
                >
                  <MessageSquare />
                  <span className="truncate">{item.title}</span>
                </Button>
              ))}
            {![
              ...destinations.map((item) => item.name),
              ...threads.map((item) => item.title),
            ].some((title) =>
              title.toLowerCase().includes(query.trim().toLowerCase()),
            ) && <p className="p-2 text-muted-foreground">No results</p>}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Conversation history</DialogTitle>
            <DialogDescription>Reopen a saved conversation.</DialogDescription>
          </DialogHeader>
          {threads.length ? (
            threads.map((t) => (
              <Button
                className="justify-start truncate"
                variant="ghost"
                key={t.id}
                onClick={() => run(() => openThread(t.id))}
              >
                <MessageSquare />
                {t.title}
              </Button>
            ))
          ) : (
            <p>No saved conversations.</p>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add connection</DialogTitle>
            <DialogDescription>
              Register an inference server or vector database.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={add}>
            <Picker
              label="Protocol"
              value={protocol}
              items={Object.entries(protocols).map(([id, name]) => ({
                id,
                name,
              }))}
              onChange={(v) => setProtocol(v as Protocol)}
            />
            <label className="field">
              Name
              <Input
                name="name"
                required
                maxLength={80}
                placeholder="Local inference"
              />
            </label>
            <label className="field">
              Approved endpoint
              <Input readOnly value={endpoints[protocol] || ""} />
            </label>
            {protocol === "qdrant" && (
              <label className="field">
                <input type="checkbox" name="writable" /> Allow document
                indexing on this connection
              </label>
            )}
            <label className="field">
              API key (optional)
              <Input name="key" type="password" autoComplete="off" />
            </label>
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy || !endpoints[protocol]}>
              {busy ? <LoaderCircle /> : <Check />}Save connection
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
