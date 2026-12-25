// Regenerate language bindings from the portable runtime operation contract.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = 'packages/agentsam-contracts/schemas/runtime-operations.v1.json';
const catalog = JSON.parse(readFileSync(resolve(root, source), 'utf8'));
const groups = ['health', 'terminal', 'filesystem', 'process', 'git', 'container', 'pty'];
const order = ['health', 'terminal', 'filesystem', 'process', 'git', 'pty', 'container'];
if (catalog.protocol !== 'agentsam.runtime.v1' || Object.keys(catalog.groups).length !== groups.length) throw Error('Invalid runtime operation contract');
const ids = new Set();
const valid = id => typeof id === 'string' && /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(id);
for (const group of groups) {
  if (!Array.isArray(catalog.groups[group])) throw Error('Missing group: ' + group);
  for (const {id, effect, nativeCommand, resultSchema} of catalog.groups[group]) {
    if (!valid(id) || ids.has(id) || !['read', 'write'].includes(effect)) throw Error('Invalid/duplicate operation: ' + id);
    if (nativeCommand !== undefined && (group !== "git" || effect !== "write" || !/^[a-z][a-z0-9-]*$/.test(nativeCommand) || id !== "git.command." + nativeCommand)) throw Error("Invalid native Git binding: " + id);
    if (resultSchema !== undefined) {
      if (!/^[a-z0-9-]+\.v[0-9]+\.schema\.json$/.test(resultSchema)) throw Error("Invalid result schema: " + id);
      JSON.parse(readFileSync(resolve(root, dirname(source), resultSchema), "utf8"));
    }
    ids.add(id);
  }
}
for (const id of catalog.providerAliases) {
  if (!valid(id) || ids.has(id)) throw Error('Invalid/duplicate provider alias: ' + id);
  ids.add(id);
}
const banner = '// Generated from ' + source + '. Run node scripts/generate-runtime-operations.mjs.\n';
const array = (values) => '[\n' + values.map(value => '  ' + JSON.stringify(value) + ',').join('\n') + '\n]';
const items = group => catalog.groups[group].map(item => item.id);
let js = banner + '\n';
for (const group of groups) js += 'export const RUNTIME_' + group.toUpperCase() + '_OPERATIONS = Object.freeze(' + array(items(group)) + ');\n\n';
js += `export const RUNTIME_MACHINE_OPERATIONS = Object.freeze([
  ...RUNTIME_FILESYSTEM_OPERATIONS,
  ...RUNTIME_PROCESS_OPERATIONS,
  ...RUNTIME_GIT_OPERATIONS,
]);

export const RUNTIME_OPERATION_IDS = Object.freeze([
  ...RUNTIME_HEALTH_OPERATIONS,
  ...RUNTIME_TERMINAL_OPERATIONS,
  ...RUNTIME_MACHINE_OPERATIONS,
  ...RUNTIME_PTY_OPERATIONS,
  ...RUNTIME_CONTAINER_OPERATIONS,
]);

export const RUNTIME_OPERATION_ID_SET = new Set(RUNTIME_OPERATION_IDS);

`;
js += 'export const RUNTIME_OPERATION_RESULT_SCHEMAS = Object.freeze(' + JSON.stringify(Object.fromEntries(order.flatMap(group => catalog.groups[group]).filter(item=>item.resultSchema).map(item=>[item.id,item.resultSchema])),null,2) + ');\n\n';
js += 'export const RUNTIME_PROVIDER_OPERATION_ALIASES = Object.freeze(' + array(catalog.providerAliases) + ');\n\n';
js += 'const READ_ONLY_OPERATIONS = new Set(' + array(order.flatMap(group => catalog.groups[group].filter(item => item.effect === 'read').map(item => item.id))) + ');\n\n';
js += "// Unknown operations fail closed as writes.\nexport function runtimeOperationEffect(operation) {\n  return READ_ONLY_OPERATIONS.has(operation) ? 'read' : 'write';\n}\n";
let rust = banner + '\n';
const names = new Set();
for (const group of order) for (const {id} of catalog.groups[group]) {
  const name = id.toUpperCase().replace(/[.-]/g, '_');
  if (names.has(name)) throw Error('Rust constant collision: ' + name);
  names.add(name);
  rust += 'pub const ' + name + ': &str = ' + JSON.stringify(id) + ';\n';
}
const gitNative = catalog.groups.git.filter(row => row.nativeCommand);
const gitBindings = [...gitNative.map(row => [row.id, row.nativeCommand]), ...Object.entries(catalog.gitExecution.aliases)];
const policy = catalog.gitExecution.policy;
const domains = catalog.gitExecution.domains;
const features = catalog.gitExecution.featureVersions;
for (const [name, commands] of Object.entries(policy)) {
  if (!/^[a-zA-Z]+$/.test(name) || !Array.isArray(commands) || commands.some(c => !/^[a-z][a-z0-9-]*$/.test(c))) throw Error("Invalid Git policy table: " + name);
}
rust += '\n// Native Git command bindings and shared policy tables.\n';
rust += 'pub const GIT_BINDINGS: &[(&str, &str)] = &[\n' + gitBindings.map(([id, command]) => '    (' + JSON.stringify(id) + ', ' + JSON.stringify(command) + '),').join('\n') + '\n];\n';
for (const [name, commands] of Object.entries(policy)) rust += 'pub const GIT_' + name.replace(/([A-Z])/g, '_$1').toUpperCase() + ': &[&str] = &[' + commands.map(c => JSON.stringify(c)).join(', ') + '];\n';

rust += 'pub const GIT_DOMAINS: &[(&str, &[&str])] = &[\n' + domains.map(row => '    (' + JSON.stringify(row.name) + ', &[' + row.commands.map(c => JSON.stringify(c)).join(', ') + ']),').join('\n') + '\n];\n';
rust += 'pub const GIT_FEATURE_VERSIONS: &[(&str, (u32, u32))] = &[\n' + Object.entries(features).map(([name,[maj,min]]) => '    (' + JSON.stringify(name) + ', (' + maj + ', ' + min + ')),').join('\n') + '\n];\n';
const gitGo = banner + 'package gitapi\n\n// Operations is the Git contract subset served by this package.\nvar Operations = []string{\n' + items('git').map(id => '\t' + JSON.stringify(id) + ',').join('\n') + '\n}\n\n// nativeCommands binds exact Git subcommands; no per-command executor is generated.\nvar nativeCommands = map[string]string{\n' + gitNative.map(row => '\t' + (JSON.stringify(row.id) + ':').padEnd(Math.max(...gitNative.map(item => JSON.stringify(item.id).length + 1)) + 1) + JSON.stringify(row.nativeCommand) + ',').join('\n') + '\n}\n';
const gitPolicyGo = banner + 'package gitapi\n\n' + Object.entries(policy).map(([name, commands]) => 'var ' + name + ' = setOf(' + commands.map(c => JSON.stringify(c)).join(', ') + ')').join('\n') + '\n\nvar commandDomains = []domain{\n' + domains.map(row => '\t{' + JSON.stringify(row.name) + ', []string{' + row.commands.map(c => JSON.stringify(c)).join(', ') + '}},').join('\n') + '\n}\n\nvar featureVersions = map[string][2]int{\n' + Object.entries(features).map(([name,[maj,min]]) => '\t' + JSON.stringify(name) + ': {' + maj + ', ' + min + '},').join('\n') + '\n}\n';
const python = banner.replace(/^\/\//, '#') + '\n' + order.flatMap(group => items(group)).map(id => id.toUpperCase().replace(/[.-]/g, '_') + ' = ' + JSON.stringify(id)).join('\n') + '\n\nGIT_BINDINGS = ' + JSON.stringify(Object.fromEntries(gitBindings), null, 4) + '\nGIT_POLICY = ' + JSON.stringify(policy, null, 4) + '\nGIT_DOMAINS = ' + JSON.stringify(domains, null, 4) + '\nGIT_FEATURE_VERSIONS = ' + JSON.stringify(features, null, 4) + '\n';
for (const [path, expected] of Object.entries({
  'packages/runtime-protocol/src/operations.js': js,
  'native/agentsam-machine/core/src/runtime_operations.rs': rust,
  'apps/agentsam-go-worker/runtime/internal/gitapi/runtime_operations_gen.go': gitGo,
  'apps/agentsam-go-worker/runtime/internal/gitapi/runtime_policy_gen.go': gitPolicyGo,
  'python/agentsam_sdk/runtime/runtime_operations.py': python,
})) {
  const target = resolve(root, path);
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== expected) throw Error('Stale generated runtime vocabulary: ' + path);
  } else {
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, expected);
  }
}
