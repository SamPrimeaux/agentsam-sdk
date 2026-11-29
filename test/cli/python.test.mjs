import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  installPythonSdk,
  resolvePythonEnvironment,
  resolvePythonExecutable,
  runPythonCommand,
} from '../../src/commands/python.js';

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-python-cli-'));
}

function fakePython(environment) {
  const executable = resolvePythonExecutable(environment);
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return executable;
}

test('Python SDK uses one managed environment and supports an explicit override', () => {
  assert.equal(
    resolvePythonEnvironment({ env: {}, home: '/tmp/sam-home' }),
    '/tmp/sam-home/.venvs/agentsam-sdk',
  );
  assert.equal(
    resolvePythonEnvironment({ env: { AGENTSAM_PYTHON_ENV: '/tmp/custom-python' }, home: '/tmp/sam-home' }),
    '/tmp/custom-python',
  );
});

test('agentsam py delegates Python commands to the managed interpreter', () => {
  const root = temporaryDirectory();
  try {
    const environment = path.join(root, '.venvs', 'agentsam-sdk');
    const python = fakePython(environment);
    const calls = [];
    const spawn = (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0 };
    };
    assert.equal(runPythonCommand(['doctor', '--json'], {
      env: { AGENTSAM_PYTHON_ENV: environment }, cwd: root, spawn,
    }), 0);
    assert.deepEqual(calls[0].args, ['-m', 'agentsam_sdk.cli', 'doctor', '--json']);
    assert.equal(calls[0].command, python);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('agentsam py mcp delegates to the Python package module', () => {
  const root = temporaryDirectory();
  try {
    const environment = path.join(root, '.venvs', 'agentsam-sdk');
    const python = fakePython(environment);
    let call;
    const spawn = (command, args) => { call = { command, args }; return { status: 0 }; };
    assert.equal(runPythonCommand(['mcp', '--manifest', 'agentsam.mcp.json'], {
      env: { AGENTSAM_PYTHON_ENV: environment }, cwd: root, spawn,
    }), 0);
    assert.equal(call.command, python);
    assert.deepEqual(call.args, ['-m', 'agentsam_sdk.mcp', '--manifest', 'agentsam.mcp.json']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('agentsam py install creates a venv, installs the local MCP extra, and removes the legacy agentsam shim', () => {
  const root = temporaryDirectory();
  try {
    const environment = path.join(root, '.venvs', 'agentsam-sdk');
    const source = path.join(root, 'python');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'pyproject.toml'), '[project]\nname="agentsam-sdk"\n');
    const calls = [];
    const spawn = (command, args) => {
      calls.push({ command, args });
      if (args[0] === '-m' && args[1] === 'venv') {
        fakePython(args[2]);
      } else if (args[0] === '-m' && args[1] === 'pip' && args[2] === 'install') {
        const legacy = path.join(environment, 'bin', 'agentsam');
        fs.writeFileSync(legacy, '#!/usr/bin/env python3\nfrom agentsam_sdk.cli import main\n');
      }
      return { status: 0 };
    };
    assert.equal(installPythonSdk(['--source'], {
      env: { AGENTSAM_PYTHON_ENV: environment }, cwd: root, spawn,
    }), 0);
    assert.deepEqual(calls[0].args.slice(0, 3), ['--version']);
    assert.deepEqual(calls[1].args.slice(0, 2), ['-m', 'venv']);
    assert.ok(calls.some((call) => call.args.includes(`${source}[mcp]`)));
    assert.ok(calls.some((call) => call.args.includes('check')));
    assert.equal(fs.existsSync(path.join(environment, 'bin', 'agentsam')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
