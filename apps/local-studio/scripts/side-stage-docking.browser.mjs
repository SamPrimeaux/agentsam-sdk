// Browser fixture for the real DockedStageFrame and split handle, not a
// packaged or authenticated application acceptance test.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { build } = require("esbuild");
const frontend = fileURLToPath(new URL("../frontend/", import.meta.url));
const workbench = fileURLToPath(new URL("../../../packages/agentsam-workbench/src/shell/ResizableStage.tsx", import.meta.url));
const code = await build({
  stdin: {
    resolveDir: frontend,
    loader: "tsx",
    contents: `
import React, { useState } from "react";
import {createRoot} from "react-dom/client";
import {DockedStageFrame} from "./agentsam/DockedStageFrame";
import {SIDE_STAGE_DOCK_DRAG_TYPE, sideStageBounds, clampSideStageWidth} from "./src/lib/work/side-stage-layout";
import {ResizableStageHandle} from ${JSON.stringify(workbench)};
function Fixture() {
  const [dock, setDock] = useState("right");
  const [width, setWidth] = useState(420);
  const [focused, setFocused] = useState(false);
  const bounds = sideStageBounds(1000, 260);
  const handle = <ResizableStageHandle className="studio-separator" label="Resize Side Stage" value={width} min={bounds.min} max={bounds.max}
    onDoubleClick={() => setFocused(f => !f)} onDrag={delta => setWidth(w => clampSideStageWidth(w + (dock === "left" ? delta : -delta), bounds))} />;
  const inspector = <div><button draggable onDragStart={event => { event.dataTransfer.setData(SIDE_STAGE_DOCK_DRAG_TYPE, "move"); event.dataTransfer.effectAllowed = "move"; }}>Drag stage</button>
    <button aria-label="Toggle fullscreen" onClick={() => setFocused(f => !f)}>Focus</button>
    <input aria-label="Unsaved edit" defaultValue="original" /><iframe title="Live document" srcDoc="<input value='iframe draft'>" /></div>;
  return <DockedStageFrame width={width} focused={focused} sideOpen codeContext={false} dock={dock} onDockChange={setDock} separator={handle} sideStage={inspector}>
    <main className="agentsam-route"><button onClick={()=>setDock(dock === "right" ? "left" : "right")}>Move stage</button><input aria-label="Main workspace draft" defaultValue="main"/></main>
  </DockedStageFrame>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`,
  },
  alias: { react: dirname(require.resolve("react/package.json")), "react-dom": dirname(require.resolve("react-dom/package.json")) },
  bundle: true,
  jsx: "automatic",
  write: false,
  format: "iife",
});
const css = readFileSync(new URL("../frontend/agentsam/platform-console.css", import.meta.url), "utf8");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => console.error(error));
  page.on("console", message => { if (message.type() === "error") console.error(message.text()); });
  await page.setContent('<div id="root"></div><style>body{margin:0}#root{display:flex;width:1000px;height:600px}.studio-separator{touch-action:none;background:#999}.platform-console-assistant{--nav-border:#999}</style>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: code.outputFiles[0].text });
  const stage = page.locator(".platform-console-stage");
  const inspector = page.locator("#agentsam-side-stage");
  const separator = page.getByRole("separator");
  await inspector.waitFor();
  console.log("mounted fixture");
  await page.getByRole("textbox", { name: "Unsaved edit" }).fill("keep my unsaved edit");
  await page.evaluate(() => {
    window.originalInspector = document.querySelector("#agentsam-side-stage");
    window.originalFrame = document.querySelector("iframe").contentWindow;
  });
  const assertRetained = async () => {
    assert.equal(await page.getByRole("textbox", { name: "Unsaved edit" }).inputValue(), "keep my unsaved edit");
    assert.ok(await page.evaluate(() => window.originalInspector === document.querySelector("#agentsam-side-stage") && window.originalFrame === document.querySelector("iframe").contentWindow));
  };
  const box = async locator => (await locator.boundingBox());
  assert.ok((await box(inspector)).x > (await box(page.locator("main"))).x);
  await page.getByRole("button", { name: "Drag stage" }).dragTo(page.locator("main"), { targetPosition: { x: 24, y: 400 } });
  await page.waitForFunction(() => document.querySelector(".platform-console-stage").dataset.sideDock === "left");
  assert.ok((await box(inspector)).x < (await box(page.locator("main"))).x);
  await assertRetained();
  const initial = (await box(inspector)).width;
  const seam = await box(separator);
  await page.mouse.move(seam.x + 5, seam.y + 200);
  await page.mouse.down();
  await page.mouse.move(seam.x + 105, seam.y + 200, { steps: 8 });
  await page.mouse.up();
  assert.ok((await box(inspector)).width > initial + 90);
  await separator.focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await separator.getAttribute("aria-valuenow"), "512");
  await assertRetained();
  await separator.dblclick();
  assert.equal(await stage.getAttribute("data-assistant-focused"), "true");
  assert.equal(await page.locator("main").isVisible(), false);
  await page.getByRole("button", { name: "Toggle fullscreen" }).click();
  assert.equal(await page.locator("main").isVisible(), true);
  await assertRetained();
  await page.getByRole("button", { name: "Move stage" }).click();
  assert.equal(await stage.getAttribute("data-side-dock"), "right");
  assert.ok((await box(inspector)).x > (await box(page.locator("main"))).x);
  await assertRetained();
  console.log("PASS: native drag docking, controlled dock change, pointer/keyboard resizing, focus/restore, unsaved draft and iframe identity");
} finally {
  await browser.close();
}
