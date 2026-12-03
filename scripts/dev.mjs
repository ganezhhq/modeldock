import { spawnSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
const require = createRequire(import.meta.url);
const args = [
  "compose",
  "--project-name",
  "modeldock-dev",
  "-f",
  "compose.yaml",
  "-f",
  "deploy/dev.queue.yaml",
  "up",
  "-d",
  "--wait",
  "--wait-timeout",
  "90",
  "broker",
];
if (!process.env.MODELDOCK_BROKER_URL) {
  const queue = spawnSync("docker", args, {
    stdio: "inherit",
    windowsHide: true,
  });
  if (queue.status !== 0) {
    console.error(
      "Start Docker Desktop or run npm run dev:lite for synchronous indexing.",
    );
    process.exit(1);
  }
}
const env = {
  ...process.env,
  MODELDOCK_BROKER_URL:
    process.env.MODELDOCK_BROKER_URL ||
    "amqp://modeldock:local-worker@127.0.0.1:5678//",
  PYTHONPATH: resolve("backend"),
};
const cli = resolve(
  dirname(require.resolve("concurrently/package.json")),
  require("concurrently/package.json").bin.concurrently,
);
const child = spawn(
  process.execPath,
  [
    cli,
    "--kill-others",
    "--names",
    "api,web,worker",
    "node scripts/api.mjs",
    "npm run dev -w apps/web",
    "node scripts/worker.mjs",
  ],
  { stdio: "inherit", env, windowsHide: true },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 1));
