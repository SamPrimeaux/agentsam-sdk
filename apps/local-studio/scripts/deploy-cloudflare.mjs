import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertArtifactBoundary } from "../../../src/lib/deploy/artifact-boundary.js";
import { assertCurrentMainDeployment, parseRemoteMainRef } from "./deploy-main-guard.mjs";

const git = (args) => execFileSync("git", args, {
  encoding: "utf8",
  timeout: 15000,
  env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
}).trim();

// Verify actual remote main immediately before cf: another agent may
// already have merged a newer release during the build.
const gitSha = git(["rev-parse", "HEAD"]);
const remoteMainSha = parseRemoteMainRef(git(["ls-remote", "--exit-code", "origin", "refs/heads/main"]));
assertCurrentMainDeployment(gitSha, remoteMainSha);

// Recheck final public bytes immediately before uploading.
assertArtifactBoundary(fileURLToPath(new URL("../.output/public/", import.meta.url)));
// Reject a stale or alias-stripped artifact before the upload.
execFileSync(process.execPath, [fileURLToPath(new URL('./verify-asrust-vault-bundle.mjs', import.meta.url))], {stdio:'inherit'});
execFileSync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  [
    "--no-install",
    "cf",
    "deploy",
    // Repo config is canonical; remote metadata-only diffs (database_name,
    // service environment, pipeline/stream field name) otherwise abort upload.
    "--force",
    "--provision=false",
    "--tag",
    gitSha,
    "--message",
    "git_sha=" + gitSha,
  ],
  { cwd: fileURLToPath(new URL("../backend/", import.meta.url)), stdio: "inherit", env: process.env },
);
