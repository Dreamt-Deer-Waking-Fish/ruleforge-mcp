import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  auditAiRules,
  detectProjectStack,
  generateStarterRules,
  validateMcpConfig,
} from '../dist/auditor.js';

test('auditAiRules detects package manager contradictions, broken mdc frontmatter, and missing guardrails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-audit-'));
  try {
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Rules\nAlways use pnpm install for packages.\nAlways indent with spaces.\n', 'utf8');
    fs.mkdirSync(path.join(dir, '.cursor', 'rules'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.cursor', 'rules', 'frontend.mdc'),
      'Always use npm install for dependencies.\nUse tabs for indentation.\n',
      'utf8',
    );
    fs.writeFileSync(path.join(dir, '.cursorrules'), 'Legacy rule file\n', 'utf8');

    const report = auditAiRules(dir);
    const codes = new Set(report.findings.map((f) => f.code));
    assert.ok(codes.has('CONFLICTING_PACKAGE_MANAGERS'));
    assert.ok(codes.has('CONFLICTING_INDENTATION'));
    assert.ok(codes.has('MISSING_MDC_FRONTMATTER'));
    assert.ok(codes.has('DEPRECATED_CURSORRULES'));
    assert.ok(codes.has('MISSING_SECURITY_GUARDRAIL'));
    assert.ok(codes.has('MISSING_VERIFICATION_GATE'));
    assert.ok(report.score < 50);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('detectProjectStack & generateStarterRules produce high-scoring clean rules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-stack-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ dependencies: { next: '15.0.0', react: '19.0.0' }, devDependencies: { typescript: '5.8.0', vitest: '3.0.0', eslint: '9.0.0' } }),
    );
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    const stack = detectProjectStack(dir);
    assert.ok(stack.languages.includes('TypeScript'));
    assert.ok(stack.frameworks.includes('Next.js'));
    assert.ok(stack.packageManagers.includes('pnpm'));

    const generated = generateStarterRules(dir, 'all');
    assert.ok(generated['AGENTS.md'].includes('pnpm'));
    assert.ok(generated['.cursor/rules/core.mdc'].startsWith('---'));

    fs.writeFileSync(path.join(dir, 'AGENTS.md'), generated['AGENTS.md']);
    const audit = auditAiRules(dir);
    assert.equal(audit.score, 100);
    assert.equal(audit.grade, 'A');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateMcpConfig flags hardcoded secrets and unpinned @latest npx packages', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-mcp-'));
  try {
    const cfgPath = path.join(dir, 'mcp.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          demo: {
            command: 'npx',
            args: ['-y', 'some-mcp@latest'],
            env: {
              OPENAI_API_KEY: 'sk-proj-1234567890abcdefghijklmnop',
            },
          },
        },
      }),
    );
    const res = validateMcpConfig(cfgPath);
    const codes = new Set(res.findings.map((f) => f.code));
    assert.equal(res.validJson, true);
    assert.ok(codes.has('HARDCODED_MCP_ENV_SECRET'));
    assert.ok(codes.has('UNPINNED_NPX_LATEST'));
    assert.ok(res.score < 80);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP stdio JSON-RPC initialize & tools/list handshake succeeds end-to-end', async () => {
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: process.cwd(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const ln of lines) {
      if (ln.trim()) responses.push(JSON.parse(ln));
    }
  });

  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
  send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    },
  });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });

  await new Promise((resolve) => setTimeout(resolve, 600));
  child.kill();

  const initResp = responses.find((r) => r.id === 1);
  const listResp = responses.find((r) => r.id === 2);
  assert.ok(initResp?.result?.serverInfo?.name === 'ruleforge-mcp');
  const toolNames = (listResp?.result?.tools ?? []).map((t) => t.name);
  assert.deepEqual(
    toolNames.sort(),
    ['audit_ai_rules', 'detect_project_stack', 'generate_starter_rules', 'validate_mcp_config'],
  );
});
