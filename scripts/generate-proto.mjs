import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const protoDir = path.join(root, 'protocol/rpc/v1');
const protoFiles = ['common.proto', 'errors.proto', 'knowledge.proto'];
// grpc-tools is a manual codegen tool, not a runtime or CI dependency: its
// installer downloads a native protoc binary through node-pre-gyp/tar, which
// must not ride along in every root install. Fetch the pinned release on
// demand into a cache prefix instead of declaring it in devDependencies.
const GRPC_TOOLS_VERSION = '1.13.1';

function grpcToolsPaths(prefix) {
  return {
    include: path.join(prefix, 'node_modules/grpc-tools/bin'),
    protoc: path.join(prefix, 'node_modules/.bin/grpc_tools_node_protoc'),
    plugin: path.join(prefix, 'node_modules/.bin/grpc_tools_node_protoc_plugin'),
  };
}

function resolveGrpcTools() {
  const local = grpcToolsPaths(root);
  if (fs.existsSync(local.protoc) && fs.existsSync(local.plugin)) return local;
  const cachePrefix = path.join(root, 'node_modules/.cache/agentsam-proto');
  const cached = grpcToolsPaths(cachePrefix);
  if (fs.existsSync(cached.protoc) && fs.existsSync(cached.plugin)) return cached;
  fs.mkdirSync(cachePrefix, { recursive: true });
  const install = spawnSync('npm', [
    'install', '--prefix', cachePrefix, '--no-save', '--package-lock=false',
    '--no-audit', '--no-fund', `grpc-tools@${GRPC_TOOLS_VERSION}`,
  ], { cwd: root, encoding: 'utf8', stdio: 'inherit' });
  if (install.status !== 0 || !fs.existsSync(cached.protoc) || !fs.existsSync(cached.plugin)) {
    throw new Error(`grpc-tools@${GRPC_TOOLS_VERSION} is required to generate RPC bindings; on-demand install failed.`);
  }
  return cached;
}

export function generateProto(outDir = path.join(root, 'src/rpc/generated')) {
  const { include: grpcInclude, protoc, plugin } = resolveGrpcTools();
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const result = spawnSync(protoc, [
    `--proto_path=${protoDir}`,
    `--proto_path=${grpcInclude}`,
    `--js_out=import_style=commonjs,binary:${outDir}`,
    `--grpc_out=grpc_js:${outDir}`,
    `--plugin=protoc-gen-grpc=${plugin}`,
    ...protoFiles,
  ], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    throw new Error(`protobuf generation failed with exit code ${result.status}`);
  }
  fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n');
  return outDir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  generateProto();
  console.log('Generated RPC bindings in src/rpc/generated');
}
