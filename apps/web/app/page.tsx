"use client";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Workspace } from "../components/workspace";
import { Layers3 } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";

type State =
  | "initializing"
  | "loading"
  | "storage"
  | "tested"
  | "owner"
  | "login"
  | "playground"
  | "recovery";
const titles: Record<State, string> = {
  initializing: "Resume database setup",
  loading: "Opening ModelDock",
  storage: "Set up local storage",
  tested: "Local storage is ready",
  owner: "Create your account",
  login: "Sign in",
  playground: "Playground",
  recovery: "Restore access to storage",
};

async function api(path: string, body?: object) {
  const response = await fetch("/api/v1/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined
        ? {}
        : { "Content-Type": "application/json", "X-ModelDock-Request": "1" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  if (response.status === 401 && path === "auth/me") return null;
  const result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      result.detail ?? "The service is unavailable. Please retry.",
    );
  return result;
}

export default function Foundation() {
  const [state, setState] = useState<State>("loading");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [store, setStore] = useState({
    provider: "sqlite",
    host: "127.0.0.1",
    port: 5432,
    database: "modeldock",
    username: "modeldock",
    password: "",
    sslmode: "require",
  });
  const dbName = store.provider === "postgres" ? "PostgreSQL" : "SQLite";

  async function refresh() {
    let { state: next } = await api("setup/status");
    if (next === "login") {
      const owner = await api("auth/me");
      if (owner) {
        setName(owner.display_name);
        next = "playground";
      }
    }
    setState(next);
  }

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Please retry.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void run(refresh);
  }, []);
  useEffect(() => {
    if (state !== "loading")
      window.history.replaceState(
        null,
        "",
        state === "playground" &&
          [
            "/connections",
            "/training",
            "/workflows",
            "/knowledge",
            "/vector-explorer",
          ].includes(location.pathname)
          ? location.pathname
          : ["playground", "login"].includes(state)
            ? "/" + state
            : "/setup",
      );
  }, [state]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    void run(async () => {
      if (state === "owner") {
        await api("setup/owner", fields);
        setState("login");
      } else {
        const owner = await api("auth/login", fields);
        setName(owner.display_name);
        setState("playground");
      }
    });
  }

  if (state === "playground")
    return (
      <Workspace
        name={name}
        logout={async () => {
          await api("auth/logout", {});
          setName("");
          setState("login");
        }}
      />
    );
  return (
    <main className="authwrap">
      <aside className="authbrand">
        <div className="brand">
          <span className="brandicon">
            <Layers3 />
          </span>
          ModelDock
        </div>
        <h2>Connect models. Shape intelligence.</h2>
      </aside>
      <section className="auth" aria-busy={busy}>
        <h1>{titles[state]}</h1>
        {state === "storage" && (
          <>
            <label className="field">
              Application storage
              <select
                value={store.provider}
                onChange={(e) =>
                  setStore({ ...store, provider: e.target.value })
                }
              >
                <option value="sqlite">SQLite · local file</option>
                <option value="postgres">PostgreSQL · existing server</option>
              </select>
            </label>
            {store.provider === "sqlite" ? (
              <p>Store your account and workspace in the local data folder.</p>
            ) : (
              <>
                {(["host", "database", "username", "password"] as const).map(
                  (field) => (
                    <label className="field" key={field}>
                      {field[0].toUpperCase() + field.slice(1)}
                      <Input
                        autoComplete="off"
                        type={field === "password" ? "password" : "text"}
                        value={store[field]}
                        onChange={(e) =>
                          setStore({ ...store, [field]: e.target.value })
                        }
                      />
                    </label>
                  ),
                )}
                <label className="field">
                  Port
                  <Input
                    type="number"
                    min="1"
                    max="65535"
                    value={store.port}
                    onChange={(e) =>
                      setStore({ ...store, port: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="field">
                  Transport security
                  <select
                    value={store.sslmode}
                    onChange={(e) =>
                      setStore({ ...store, sslmode: e.target.value })
                    }
                  >
                    <option value="require">Require TLS</option>
                    <option value="verify-full">
                      Verify server certificate
                    </option>
                    <option value="disable">
                      Local development without TLS
                    </option>
                  </select>
                </label>
              </>
            )}
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api("setup/test", store);
                  setState("tested");
                })
              }
            >
              {busy ? "Checking storage…" : "Test storage"}
            </Button>
          </>
        )}
        {(state === "tested" || state === "initializing") && (
          <>
            <p>
              {state === "tested"
                ? "Storage checks passed. Initialize " +
                  dbName +
                  " and create the account and session tables to continue."
                : "Setup was interrupted. Resume to finish preparing the database."}
            </p>
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api("setup/initialize", store);
                  setStore({ ...store, password: "" });
                  setState("owner");
                })
              }
            >
              {busy ? "Creating tables…" : "Set up database"}
            </Button>
          </>
        )}
        {state === "tested" && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => setState("storage")}
          >
            Change storage settings
          </Button>
        )}
        {(state === "login" || state === "owner") && (
          <form key={state} onSubmit={submit}>
            <label>
              Username
              <Input
                name="username"
                autoComplete="username"
                maxLength={80}
                required
              />
            </label>
            {state === "owner" && (
              <label>
                Display name
                <Input
                  name="display_name"
                  autoComplete="name"
                  maxLength={100}
                  required
                />
              </label>
            )}
            <label>
              {state === "owner"
                ? "Password (at least 12 characters)"
                : "Password"}
              <Input
                type="password"
                name="password"
                required
                maxLength={256}
                minLength={state === "owner" ? 12 : 1}
                autoComplete={
                  state === "owner" ? "new-password" : "current-password"
                }
              />
            </label>
            {state === "owner" && (
              <label>
                Confirm password
                <Input
                  type="password"
                  name="confirmation"
                  autoComplete="new-password"
                  required
                  maxLength={256}
                />
              </label>
            )}
            <Button disabled={busy}>
              {busy
                ? "Please wait…"
                : state === "owner"
                  ? "Create account"
                  : "Sign in"}
            </Button>
          </form>
        )}
        {state === "recovery" && (
          <p>
            ModelDock could not open this installation. Check the configured
            data folder, its permissions, and the database file, then retry.
          </p>
        )}
        {(state === "recovery" || (state === "loading" && error)) && (
          <Button disabled={busy} onClick={() => run(refresh)}>
            Retry
          </Button>
        )}

        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  );
}
