#!/usr/bin/env node
/**
 * Generated-section authoring CLI. Uses the CMS's own acceptance code, so a
 * record that passes `check` here is a record the CMS will accept.
 *
 *   section contract            print the acceptance contract (tags, attributes, setting types, rules)
 *   section check <record.json> validate a { definition, settings, canonical } record; exit 1 with the reason if not
 */
import { readFileSync } from "node:fs";
import { GENERATED_SECTION_CONTRACT, inspectGeneratedSection } from "../backend/cms/generated-section.mjs";

const [command = "help", file] = process.argv.slice(2);
const print = (value) => console.log(JSON.stringify(value, null, 2));

if (command === "contract") {
  print(GENERATED_SECTION_CONTRACT);
} else if (command === "check") {
  if (!file) { console.error("usage: section check <record.json>"); process.exit(2); }
  let record;
  try { record = JSON.parse(readFileSync(file, "utf8")); } catch (error) { console.error("Cannot read " + file + ": " + error.message); process.exit(2); }
  const checked = inspectGeneratedSection(record, "preview-section");
  if (!checked.ok) { print({ ok: false, error: checked.error }); process.exit(1); }
  print({ ok: true, type: checked.type, label: checked.definition.label, settings: Object.keys(checked.fields), htmlChars: checked.canonical.html.length, cssChars: checked.canonical.css.length });
} else {
  console.log("usage: section contract | section check <record.json>");
  process.exit(command === "help" ? 0 : 2);
}
