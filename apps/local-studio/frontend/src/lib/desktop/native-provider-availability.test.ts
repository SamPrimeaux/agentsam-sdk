import assert from "node:assert/strict";
import test from "node:test";
import { nativeProviderAvailability, unknownNativeProviderAvailability } from "./native-provider-availability.ts";

const config = { ok: true, schema: "agentsam.public-config.v1", app_id: "local-studio" };
test("Google Desktop readiness uses only its own client id, not the browser or CLI", () => {
  assert.equal(nativeProviderAvailability({...config, google_client_id:"web", google_desktop_client_id:"cli", google_agent_desktop_client_id:null, native_oauth_providers:[{id:"google",available:true}]}).google,"unavailable");
  assert.equal(nativeProviderAvailability({...config, google_agent_desktop_client_id:"desktop", native_oauth_providers:[{id:"google",available:false}]}).google,"configured");
});
test("known provider readiness is projected without guessing other lanes", () => {
  assert.deepEqual(nativeProviderAvailability({...config, native_oauth_providers:[{id:"github",available:true},{id:"cloudflare",available:false},{id:"inneranimalmedia",available:true},{id:"chatgpt",available:true}]}), {google:"unknown",github:"configured",cloudflare:"unavailable",inneranimalmedia:"configured",openai:"unknown"});
});
test("OpenAI OIDC is independent of hosted ChatGPT and API keys", () => {
  assert.equal(nativeProviderAvailability({...config,native_oauth_providers:[{id:"openai",available:true},{id:"chatgpt",available:false}]}).openai,"configured");
});
test("older, failed, malformed and ambiguous metadata remains unverified", () => {
  for (const value of [null, {}, {...config, ok:false}, config, {...config,native_oauth_providers:[{id:"github",available:true},{id:"github",available:false},{id:"cloudflare",available:"true"}]}]) {
    assert.deepEqual(nativeProviderAvailability(value), unknownNativeProviderAvailability());
  }
});
