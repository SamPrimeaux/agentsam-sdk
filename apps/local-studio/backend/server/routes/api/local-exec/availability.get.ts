import { defineHandler } from "nitro/h3";
import { cloudflareEnv, hasSdkBearer } from "../../../lib/cloudflare-runtime";
import { isLocalBashAvailable, isLocalCaffeinateAvailable } from "@inneranimalmedia/agentsam-sdk/sam/local-script-runtime";

export default defineHandler(async (event) => {
  const env = cloudflareEnv(event);
  if (!(await hasSdkBearer(event.req as unknown as Request, env))) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  return Response.json({
    ok: true,
    bash: isLocalBashAvailable(),
    caffeinate: isLocalCaffeinateAvailable(),
    platform: process.platform,
  });
});
