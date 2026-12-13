#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  auditAiRules,
  detectProjectStack,
  generateStarterRules,
  validateMcpConfig,
} from './auditor.js';

// Optional standalone CLI mode for CI / terminal users: `ruleforge-mcp --audit [dir]`
if (process.argv.includes('--audit')) {
  const idx = process.argv.indexOf('--audit');
  const targetDir = process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')
    ? process.argv[idx + 1]
    : process.cwd();
  const report = auditAiRules(targetDir);
  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(report.summaryMarkdown + '\n');
  }
  const hasErrors = report.findings.some((f) => f.severity === 'error');
  process.exit(hasErrors ? 1 : 0);
}

const server = new McpServer({
  name: 'ruleforge-mcp',
  version: '1.0.0',
});

server.tool(
  'audit_ai_rules',
  'Audit .cursor/rules, .cursorrules, CLAUDE.md, AGENTS.md, and Copilot/Windsurf instructions for contradictory directives, token bloat, missing security/test guardrails, broken .mdc frontmatter, and leaked secrets.',
  {
    projectPath: z.string().default('.').describe('Path to the repository root to audit.'),
  },
  async ({ projectPath }) => {
    const report = auditAiRules(projectPath);
    return {
      content: [
        {
          type: 'text',
          text: `${report.summaryMarkdown}\n\n\`\`\`json\n${JSON.stringify(
            {
              score: report.score,
              grade: report.grade,
              totalRuleFiles: report.totalRuleFiles,
              totalEstimatedTokens: report.totalEstimatedTokens,
              findingsCount: report.findings.length,
            },
            null,
            2,
          )}\n\`\`\``,
        },
      ],
    };
  },
);

server.tool(
  'detect_project_stack',
  'Inspect repository manifests and lockfiles to detect languages, frameworks, package manager, test runner, linters, and recommended AI coding guardrails.',
  {
    projectPath: z.string().default('.').describe('Path to the repository root.'),
  },
  async ({ projectPath }) => {
    const stack = detectProjectStack(projectPath);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(stack, null, 2),
        },
      ],
    };
  },
);

server.tool(
  'generate_starter_rules',
  'Generate clean, conflict-free, token-efficient starter AGENTS.md, CLAUDE.md, or .cursor/rules/core.mdc tailored to the detected project stack.',
  {
    projectPath: z.string().default('.').describe('Path to the repository root.'),
    targetFormat: z
      .enum(['agents_md', 'claude_md', 'cursor_mdc', 'all'])
      .default('agents_md')
      .describe('Target rule file format to generate.'),
  },
  async ({ projectPath, targetFormat }) => {
    const files = generateStarterRules(projectPath, targetFormat);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(files, null, 2),
        },
      ],
    };
  },
);

server.tool(
  'validate_mcp_config',
  'Validate .cursor/mcp.json, .vscode/mcp.json, or claude_desktop_config.json for JSON validity, missing transports, hardcoded plaintext secrets, and unpinned @latest npx supply-chain risks.',
  {
    configPath: z.string().describe('Path to the MCP JSON configuration file to audit.'),
  },
  async ({ configPath }) => {
    const result = validateMcpConfig(configPath);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`ruleforge-mcp fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
