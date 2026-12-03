import { spawn } from "node:child_process";
const python =
  process.platform === "win32"
    ? ".venv/Scripts/python.exe"
    : ".venv/bin/python";
const child = spawn(
  python,
  [
    "-m",
    "celery",
    "-A",
    "modeldock.jobs:queue",
    "worker",
    "--pool=solo",
    "--concurrency=1",
    "--loglevel=WARNING",
  ],
  { stdio: "inherit", windowsHide: true },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 1));
