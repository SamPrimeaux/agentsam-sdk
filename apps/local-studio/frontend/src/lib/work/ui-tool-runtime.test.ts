import assert from "node:assert/strict";
import test from "node:test";
import { zipSync, strToU8 } from "fflate";
import { createUiToolRuntime, type UiToolDeps } from "./ui-tool-runtime.ts";

const zipBytes = zipSync({ "app/index.html": strToU8("<p>x</p>"), "app/a.js": strToU8("1") });
const attachments = [
  { name: "App listing-html.zip", mimeType: "application/zip", size: 100, kind: "file" as const },
  { name: "notes.md", mimeType: "text/markdown", size: 10, kind: "file" as const },
];

function harness(overrides: Partial<UiToolDeps> = {}) {
  const opened: Array<{ name: string; entry?: string }> = [];
  const deps: UiToolDeps = {
    attachments,
    readAttachment: async () => zipBytes,
    openAttachment: (ref, entry) => { opened.push({ name: ref.name, entry }); return { tabId: "t1", verified: true }; },
    projectFiles: () => [{ id: "f1", path: "src/main.ts" }],
    openProjectFile: () => ({ tabId: "t2", verified: true }),
    ...overrides,
  };
  return { runtime: createUiToolRuntime(deps), opened };
}
const call = (name: string, args: object) => ({ id: "c", name, arguments: JSON.stringify(args) });

test("file_open opens a ZIP attachment and reports it from real state", async () => {
  const { runtime, opened } = harness();
  const result = await runtime.execute(call("file_open", { name: "listing-html.zip" }));
  assert.deepEqual(result, { ok: true, opened: "App listing-html.zip", viewer: "archive" });
  assert.equal(opened.length, 1);
});

test("file_open never reports success when the viewer did not open", async () => {
  const { runtime } = harness({ openAttachment: () => ({ tabId: "x", verified: false }) });
  const result = await runtime.execute(call("file_open", { name: "notes.md" }));
  assert.equal(result.ok, false);
  assert.equal(result.error, "viewer_did_not_open");
});

test("file_open entry opens inside a ZIP and rejects missing entries", async () => {
  const { runtime, opened } = harness();
  assert.equal((await runtime.execute(call("file_open", { name: "App listing-html.zip", entry: "app/index.html" }))).ok, true);
  assert.equal(opened[0].entry, "app/index.html");
  const missing = await runtime.execute(call("file_open", { name: "App listing-html.zip", entry: "nope.html" }));
  assert.equal(missing.error, "entry_not_found");
  assert.deepEqual(missing.available, ["app/a.js", "app/index.html"]);
});

test("file_open falls back to project files and lists what exists on a miss", async () => {
  const { runtime } = harness();
  assert.equal((await runtime.execute(call("file_open", { name: "src/main.ts" }))).opened, "src/main.ts");
  const miss = await runtime.execute(call("file_open", { name: "ghost.txt" }));
  assert.equal(miss.error, "not_found");
  assert.ok((miss.available as string[]).includes("notes.md"));
});

test("archive_inspect lists real entries and rejects non-archives", async () => {
  const { runtime } = harness();
  const result = await runtime.execute(call("archive_inspect", { name: "App listing-html.zip" }));
  assert.equal(result.count, 2);
  assert.equal((await runtime.execute(call("archive_inspect", { name: "notes.md" }))).error, "not_an_archive");
  assert.equal((await runtime.execute(call("editor_read", {}))).error, "unknown_tool");
});

test("original attachment reads preserve arbitrary binary bytes and scope by actual ID", async () => {
  const binary = Uint8Array.from({length: 5000}, (_, i) => i % 256);
  const attached = [
    {id:"ast_a",name:"geaux.gif",mimeType:"image/gif",size:binary.length,kind:"file" as const},
    {id:"ast_b",name:"geaux.gif",mimeType:"image/gif",size:binary.length,kind:"file" as const},
  ];
  const { runtime } = harness({attachments:attached, readAttachment:async () => binary});
  const list = await runtime.execute(call("attachment_list", {}));
  assert.deepEqual((list.attachments as Array<{id:string}>).map(ref=>ref.id), ["ast_a","ast_b"]);
  const first = await runtime.execute(call("attachment_read", {attachment_id:"ast_a"}));
  assert.equal(first.next_offset, 4096);
  const second = await runtime.execute(call("attachment_read", {attachment_id:"ast_a",offset:first.next_offset}));
  assert.equal(second.next_offset, undefined);
  assert.deepEqual(Buffer.concat([Buffer.from(String(first.content),"base64"),Buffer.from(String(second.content),"base64")]),Buffer.from(binary));
  assert.equal((await runtime.execute(call("attachment_read",{attachment_id:"someone_else"}))).error,"attachment_not_in_conversation");
  assert.equal((await runtime.execute(call("attachment_read",{attachment_id:"ast_a",offset:-1}))).error,"offset_invalid");
  assert.equal((await runtime.execute(call("file_open",{name:"geaux.gif"}))).error,"ambiguous");
});

test("attachment range tools use bounded retrieval instead of hydrating a complete original", async () => {
  const attached = [{id:"ast_range",name:"large.bin",mimeType:"application/octet-stream",size:24*1024*1024,kind:"file" as const}];
  let reads=0;
  const {runtime}=harness({
    attachments:attached,
    readAttachment:async()=>{throw Error("full read forbidden");},
    readAttachmentRange:async (ref,offset,limit)=>{
      assert.equal(ref.id,"ast_range"); assert.equal(offset,5000); assert.equal(limit,4096);
      reads++; return new Uint8Array(limit).fill(0xaa);
    },
  });
  const result=await runtime.execute(call("attachment_read",{attachment_id:"ast_range",offset:5000}));
  assert.equal(result.ok,true);
  assert.equal(result.next_offset,9096);
  assert.equal(reads,1);
});
