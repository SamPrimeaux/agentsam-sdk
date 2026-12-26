import { defineHandler } from "nitro/h3";
import { cloudflareEnv, hasSdkBearer } from "../../../lib/cloudflare-runtime";
// The narrow entry point: the sam/local-execution barrel pulls all of SAM (and
// the TypeScript compiler) into the Worker bundle.
import { createLocalScriptRuntime, isLocalBashAvailable, isLocalCaffeinateAvailable } from "@inneranimalmedia/agentsam-sdk/sam/local-script-runtime";

// Local Studio's dev/desktop server runs as real Node (unlike the deployed
// Cloudflare worker), so this is the one place in Local Studio that is
// actually able to host Superbash: it can spawn bash locally. Do not import
// this route's runtime into the deployed `worker/` bundle.
const runtime = createLocalScriptRuntime({ root: process.cwd() });

export default defineHandler(async (event) => {
  const env = cloudflareEnv(event);
  if (!(await hasSdkBearer(event.req as unknown as Request, env))) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const body = (await event.req.json().catch(() => ({}))) as {
    accountId?: string;
    actorId?: string;
    installationId?: string;
    script?: string;
    relativeCwd?: string;
    wrapper?: "none" | "caffeinate";
    idempotencyKey?: string;
  };
  if (typeof body.script !== "string" || !body.script.trim()) {
    return Response.json({ ok: false, error: "script_required" }, { status: 400 });
  }
  if (body.wrapper === "caffeinate" && !isLocalCaffeinateAvailable()) {
    return Response.json({ ok: false, error: "caffeinate_unavailable" }, { status: 409 });
  }
  if (!isLocalBashAvailable()) {
    return Response.json({ ok: false, error: "bash_unavailable" }, { status: 409 });
  }
  const receipt = await runtime.executeScript({
    accountId: body.accountId,
    actorId: body.actorId,
    installationId: body.installationId,
    script: body.script,
    relativeCwd: body.relativeCwd,
    wrapper: body.wrapper ?? "none",
    idempotencyKey: body.idempotencyKey,
  });
  return Response.json({ ok: true, receipt });
});
