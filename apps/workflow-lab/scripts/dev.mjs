import { spawnSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const build = spawnSync(process.execPath, [resolve(appRoot, "scripts/build.mjs")], { cwd: appRoot, stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);

const server = spawn(process.execPath, [resolve(appRoot, "bin/agentsam-workflow-lab.mjs"), "preview"], {
  cwd: appRoot,
  stdio: "inherit",
  env: process.env,
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.kill(signal));
}
server.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
