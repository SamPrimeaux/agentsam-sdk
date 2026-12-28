import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const frontendPackageRequire = createRequire(new URL("../frontend/package.json", import.meta.url));
const frontendRequire = createRequire(frontendPackageRequire.resolve("react-router-dom"));
const { JSDOM } = require("jsdom");
const { transformSync } = require("esbuild");
const React = frontendRequire("react");
const Router = frontendRequire("react-router-dom");
const h = React.createElement;

// Compile the real shell, using the same React/router as the frontend. The
// RangePicker stub isolates its value/onChange contract from chart assets.
const source = readFileSync(new URL("../frontend/src/pages/analytics/AnalyticsShell.tsx", import.meta.url), "utf8");
const compiled = transformSync(source, { loader: "tsx", format: "cjs", jsx: "automatic" }).code;
const componentModule = { exports: {} };
new Function("require", "module", "exports", compiled)((id) => {
  if (id === "@inneranimalmedia/analytics-ui") {
    return { RangePicker: ({ value, onChange }) => h("button", { onClick: () => onChange("7d") }, value) };
  }
  return frontendRequire(id);
}, componentModule, componentModule.exports);
const AnalyticsShell = componentModule.exports.default;

function routeContent() {
  const { section } = Router.useParams();
  const { range } = Router.useOutletContext();
  return h("output", null, section + ":" + range);
}

async function withShell({ hosted = false, embedded = false }, check) {
  const dom = new JSDOM('<main></main><iframe></iframe>', { url: "https://merchant.example/admin/analytics/overview" });
  const win = embedded ? dom.window.document.querySelector("iframe").contentWindow : dom.window;
  if (hosted) win.__agentsamAdminNavigate = () => true;
  win.document.body.innerHTML = "<main></main>";
  const original = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = frontendRequire("react-dom/client").createRoot(win.document.querySelector("main"));
  try {
    await React.act(async () => root.render(h(Router.MemoryRouter, { initialEntries: ["/analytics/overview"] },
      h(Router.Routes, null,
        h(Router.Route, { path: "/analytics", element: h(AnalyticsShell) },
          h(Router.Route, { path: ":section", element: h(routeContent) }))))));
    await check(win.document);
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    globalThis.window = original.window;
    globalThis.document = original.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = original.act;
  }
}

test("standalone merchant analytics offers its four routes without the ambiguous platform link", async () => {
  await withShell({}, (doc) => {
    const nav = doc.querySelector('nav[aria-label="Commerce analytics views"]');
    assert.deepEqual([...nav.querySelectorAll("a")].map((link) => link.textContent), ["Overview", "Finance", "Health", "Security"]);
    assert.equal(doc.querySelector(".analytics-platform-link"), null);
    assert.equal(nav.querySelector('[aria-current="page"]').textContent, "Overview");
  });
});

test("Studio-hosted commerce exposes platform analytics as a separate host transition", async () => {
  await withShell({ hosted: true }, (doc) => {
    const link = doc.querySelector(".analytics-platform-link");
    assert.equal(link.getAttribute("href"), "/admin/analytics");
    assert.equal(link.closest("nav"), null);
    assert.match(link.textContent, /Platform analytics/);
  });
});

test("embedded merchant tabs remain in the commerce router and retain the selected range", async () => {
  await withShell({ hosted: true, embedded: true }, async (doc) => {
    const nav = doc.querySelector('nav[aria-label="Commerce analytics views"]');
    assert.equal(nav.querySelectorAll("a").length, 0, "outer console must not intercept merchant view switches");
    await React.act(async () => doc.querySelector(".commerce-analytics-actions button").click());
    await React.act(async () => nav.querySelectorAll("button")[1].click());
    assert.equal(doc.querySelector("output").textContent, "finance:7d");
    assert.equal(nav.querySelector('[aria-current="page"]').textContent, "Finance");
  });
});
