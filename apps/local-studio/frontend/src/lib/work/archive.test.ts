import assert from "node:assert/strict";
import test from "node:test";
import { zipSync, strToU8 } from "fflate";
import { createArchiveWorkspace, isArchiveFile, listArchive } from "./archive.ts";

const zip = () => zipSync({
  "site/index.html": strToU8("<h1>hi</h1>"),
  "site/css/app.css": strToU8("body{}"),
  "__MACOSX/site/._index.html": strToU8("junk"),
  "site/.DS_Store": strToU8("junk"),
});

test("lists real entries, skips macOS junk, inflates nothing", () => {
  const { entries } = listArchive(zip());
  assert.deepEqual(entries.map(e => e.path), ["site/css/app.css", "site/index.html"]);
  assert.equal(isArchiveFile("App listing-html.zip"), true);
  assert.equal(isArchiveFile("a.txt"), false);
});

test("zip-slip names are never exposed", () => {
  const evil = zipSync({ "../escape.txt": strToU8("x"), "/abs.txt": strToU8("x"), "ok.txt": strToU8("ok") });
  assert.deepEqual(listArchive(evil).entries.map(e => e.path), ["ok.txt"]);
});

test("workspace browses a tree and reads text, read only", async () => {
  const ws = createArchiveWorkspace(zip());
  assert.deepEqual((await ws.list(".")).map(e => [e.path, e.kind]), [["site", "folder"]]);
  assert.deepEqual((await ws.list("site")).map(e => e.path), ["site/css", "site/index.html"]);
  assert.equal((await ws.read("site/index.html")).content, "<h1>hi</h1>");
  const write = await ws.write("site/index.html", "x", null);
  assert.equal(write.ok, false);
  await assert.rejects(ws.read("site/missing.html"));
  assert.equal((await ws.search("body"))[0].path, "site/css/app.css");
});
