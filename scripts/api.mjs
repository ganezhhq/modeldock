import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
const python =
  process.platform === "win32"
    ? ".venv/Scripts/python.exe"
    : ".venv/bin/python";
if (!existsSync(python)) {
  console.error("Create the Python environment first. See README.md.");
  process.exit(1);
}
console.log(
  "Local ModelDock workspace. Training uses the separately started runner.",
);
const api = spawn(
  python,
  [
    "-m",
    "uvicorn",
    "modeldock.api:app",
    "--app-dir",
    "backend",
    "--host",
    "127.0.0.1",
    "--port",
    process.env.MODELDOCK_API_PORT ?? "8000",
    "--no-proxy-headers",
  ],
  { stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => api.kill());
api.on("exit", (code) => process.exit(code ?? 1));
