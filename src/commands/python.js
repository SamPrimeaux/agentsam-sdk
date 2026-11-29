import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const isWindows = process.platform === 'win32';
const binDirectory = (environment) => path.join(environment, isWindows ? 'Scripts' : 'bin');
const pythonName = isWindows ? 'python.exe' : 'python';

export function resolvePythonEnvironment({ env = process.env, home = os.homedir() } = {}) {
  const configured = String(env.AGENTSAM_PYTHON_ENV || '').trim();
  return path.resolve(configured || path.join(home, '.venvs', 'agentsam-sdk'));
}

export function resolvePythonExecutable(environment) {
  return path.join(binDirectory(environment), pythonName);
}

function runProcess(command, args, { env = process.env, cwd = process.cwd(), spawn = spawnSync, stdio = 'inherit' } = {}) {
  const result = spawn(command, args, { cwd, env, stdio, windowsHide: true });
  if (result.error) {
    console.error(`AgentSam Python: ${result.error.message}`);
    return 1;
  }
  return Number.isInteger(result.status) ? result.status : 1;
}

function findBasePython({ env = process.env, spawn = spawnSync } = {}) {
  const configured = String(env.AGENTSAM_PYTHON_INTERPRETER || '').trim();
  const candidates = configured ? [configured] : ['python3', 'python'];
  for (const candidate of candidates) {
    const result = spawn(candidate, ['--version'], { env, stdio: 'ignore', windowsHide: true });
    if (!result.error && result.status === 0) return candidate;
  }
  return null;
}

function sourcePackagePath(cwd = process.cwd()) {
  const candidates = [path.resolve(cwd, 'python'), path.resolve(MODULE_ROOT, 'python')];
  return candidates.find((candidate) => fs.existsSync(path.join(candidate, 'pyproject.toml'))) || null;
}

function parseInstallArgs(args) {
  const options = { source: false, sourcePath: null, minimal: false, force: false };
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === '--source') {
      options.source = true;
      if (args[index + 1] && !args[index + 1].startsWith('-')) options.sourcePath = args[++index];
    } else if (value.startsWith('--source=')) {
      options.source = true;
      options.sourcePath = value.slice('--source='.length);
    } else if (value === '--minimal' || value === '--no-mcp') {
      options.minimal = true;
    } else if (value === '--force' || value === '--force-reinstall') {
      options.force = true;
    } else if (value === '--help' || value === '-h') {
      options.help = true;
    } else {
      options.error = `Unknown install option: ${value}`;
    }
  }
  return options;
}

function removeLegacyPythonCommand(environment) {
  if (isWindows) return false;
  const legacy = path.join(binDirectory(environment), 'agentsam');
  if (!fs.existsSync(legacy)) return false;
  try {
    const source = fs.readFileSync(legacy, 'utf8');
    if (!source.includes('agentsam_sdk.cli')) return false;
    fs.unlinkSync(legacy);
    return true;
  } catch {
    return false;
  }
}

function printPythonHelp() {
  console.log(`AgentSam Python SDK\n\nUsage:\n  agentsam py install [--source [path]] [--minimal] [--force]\n  agentsam py doctor\n  agentsam py --version\n  agentsam py repl\n  agentsam py mcp [--manifest agentsam.mcp.json] [--allow-workspace-read]\n  agentsam py <cad|data|repository> ...\n\nThe Node AgentSam CLI owns the agentsam command. Python runs in one managed\nenvironment at ~/.venvs/agentsam-sdk (override with AGENTSAM_PYTHON_ENV).\n`);
}

export function installPythonSdk(args = [], options = {}) {
  const { env = process.env, cwd = process.cwd(), spawn = spawnSync } = options;
  const installOptions = parseInstallArgs(args);
  if (installOptions.help) {
    console.log('Usage: agentsam py install [--source [path]] [--minimal] [--force]');
    return 0;
  }
  if (installOptions.error) {
    console.error(installOptions.error);
    return 2;
  }

  const environment = resolvePythonEnvironment({ env });
  const python = resolvePythonExecutable(environment);
  if (!fs.existsSync(python)) {
    const basePython = findBasePython({ env, spawn });
    if (!basePython) {
      console.error('Python 3.10 or newer is required. Install Python with Homebrew; AgentSam will keep it isolated in a virtual environment.');
      return 1;
    }
    const createCode = runProcess(basePython, ['-m', 'venv', environment], { ...options, env, cwd, spawn });
    if (createCode !== 0) return createCode;
    if (!fs.existsSync(python)) {
      console.error(`Python virtual environment was not created at ${environment}`);
      return 1;
    }
  }

  const requirementExtras = installOptions.minimal ? '' : '[mcp]';
  let requirement = `agentsam-sdk${requirementExtras}`;
  const pipArgs = ['-m', 'pip', 'install', '--upgrade'];
  if (installOptions.force || installOptions.source) pipArgs.push('--force-reinstall');
  if (installOptions.source) {
    const source = installOptions.sourcePath
      ? path.resolve(cwd, installOptions.sourcePath)
      : sourcePackagePath(cwd);
    if (!source || !fs.existsSync(path.join(source, 'pyproject.toml'))) {
      console.error('Python SDK source was not found. Run this from the AgentSam SDK repository or pass --source <python-package-path>.');
      return 2;
    }
    requirement = `${source}${requirementExtras}`;
    pipArgs.push('--editable', requirement);
  } else {
    pipArgs.push(requirement);
  }

  const installCode = runProcess(python, pipArgs, { ...options, env, cwd, spawn });
  if (installCode !== 0) return installCode;
  const checkCode = runProcess(python, ['-m', 'pip', 'check'], { ...options, env, cwd, spawn });
  if (checkCode !== 0) return checkCode;
  const removedLegacyShim = removeLegacyPythonCommand(environment);
  console.log(`AgentSam Python SDK is ready: ${environment}`);
  if (removedLegacyShim) console.log('Removed the legacy Python agentsam launcher; use the Node-owned `agentsam py` command.');
  console.log('Try: agentsam py doctor');
  return 0;
}

export function runPythonCommand(args = [], options = {}) {
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printPythonHelp();
    return 0;
  }
  if (command === 'install' || command === 'update') return installPythonSdk(rest, options);

  const { env = process.env, cwd = process.cwd(), spawn = spawnSync } = options;
  const environment = resolvePythonEnvironment({ env });
  const python = resolvePythonExecutable(environment);
  if (!fs.existsSync(python)) {
    console.error(`AgentSam Python SDK is not installed in ${environment}. Run: agentsam py install`);
    return 2;
  }

  if (command === 'repl') {
    const bootstrap = 'import agentsam_sdk as agentsam; print("AgentSam Python SDK REPL · use agentsam.AgentSamClient and agentsam.__version__")';
    return runProcess(python, ['-i', '-c', bootstrap, ...rest], { ...options, env, cwd, spawn });
  }
  if (command === 'mcp') {
    return runProcess(python, ['-m', 'agentsam_sdk.mcp', ...rest], { ...options, env, cwd, spawn });
  }
  return runProcess(python, ['-m', 'agentsam_sdk.cli', ...args], { ...options, env, cwd, spawn });
}
