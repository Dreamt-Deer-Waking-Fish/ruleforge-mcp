import * as fs from 'fs';
import * as path from 'path';

export type Severity = 'error' | 'warning' | 'info';

export interface AuditFinding {
  severity: Severity;
  code: string;
  files: string[];
  message: string;
  fix: string;
}

export interface DiscoveredRuleFile {
  relativePath: string;
  format: string;
  bytes: number;
  estimatedTokens: number;
  lines: number;
}

export interface AuditReport {
  projectPath: string;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  totalRuleFiles: number;
  totalEstimatedTokens: number;
  files: DiscoveredRuleFile[];
  findings: AuditFinding[];
  summaryMarkdown: string;
}

export interface ProjectStackReport {
  projectPath: string;
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  testRunners: string[];
  linters: string[];
  hasDocker: boolean;
  hasCiWorkflows: boolean;
  recommendedGuardrails: string[];
}

export interface McpValidationReport {
  configPath: string;
  validJson: boolean;
  serverCount: number;
  score: number;
  findings: AuditFinding[];
}

const SINGLE_RULE_CANDIDATES: Array<{ rel: string; format: string }> = [
  { rel: 'AGENTS.md', format: 'agents-md' },
  { rel: 'CLAUDE.md', format: 'claude-md' },
  { rel: 'GEMINI.md', format: 'gemini-md' },
  { rel: '.cursorrules', format: 'legacy-cursorrules' },
  { rel: '.windsurfrules', format: 'windsurfrules' },
  { rel: '.clinerules', format: 'clinerules' },
  { rel: '.github/copilot-instructions.md', format: 'copilot-instructions' },
];

const SECRET_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'OpenAI/Anthropic-style key', regex: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: 'GitHub PAT', regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/ },
  { name: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Slack Token', regex: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/ },
  { name: 'Stripe Live Secret Key', regex: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
];

function safeReadText(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8');
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function discoverRuleFiles(projectPath: string): Array<DiscoveredRuleFile & { content: string }> {
  const found: Array<DiscoveredRuleFile & { content: string }> = [];

  for (const cand of SINGLE_RULE_CANDIDATES) {
    const abs = path.join(projectPath, cand.rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const content = safeReadText(abs);
      found.push({
        relativePath: cand.rel,
        format: cand.format,
        bytes: Buffer.byteLength(content, 'utf8'),
        estimatedTokens: estimateTokens(content),
        lines: content.split(/\r?\n/).length,
        content,
      });
    }
  }

  // Scan .cursor/rules/*.mdc and *.md
  const cursorRulesDir = path.join(projectPath, '.cursor', 'rules');
  if (fs.existsSync(cursorRulesDir) && fs.statSync(cursorRulesDir).isDirectory()) {
    const entries = fs.readdirSync(cursorRulesDir).sort();
    for (const name of entries) {
      if (!name.endsWith('.mdc') && !name.endsWith('.md')) continue;
      const abs = path.join(cursorRulesDir, name);
      if (!fs.statSync(abs).isFile()) continue;
      const content = safeReadText(abs);
      found.push({
        relativePath: `.cursor/rules/${name}`,
        format: name.endsWith('.mdc') ? 'cursor-mdc' : 'cursor-md',
        bytes: Buffer.byteLength(content, 'utf8'),
        estimatedTokens: estimateTokens(content),
        lines: content.split(/\r?\n/).length,
        content,
      });
    }
  }

  return found;
}

export function auditAiRules(projectPath: string): AuditReport {
  const absRoot = path.resolve(projectPath);
  if (!fs.existsSync(absRoot)) {
    throw new Error(`Project path does not exist: ${absRoot}`);
  }

  const ruleFiles = discoverRuleFiles(absRoot);
  const findings: AuditFinding[] = [];
  let totalTokens = 0;

  if (ruleFiles.length === 0) {
    findings.push({
      severity: 'warning',
      code: 'NO_AI_RULES_FOUND',
      files: [],
      message: 'No AI coding instruction files (.cursor/rules, CLAUDE.md, AGENTS.md, etc.) found in project root.',
      fix: 'Run generate_starter_rules to create a concise, stack-aware AGENTS.md or .cursor/rules/core.mdc.',
    });
  }

  const pkgManagersMentioned = new Map<string, string[]>();
  const indentPrefs = new Map<string, string[]>();
  const mockPrefs = new Map<string, string[]>();
  const lineOwners = new Map<string, string[]>();

  let hasSecurityGuardrail = false;
  let hasVerifyGuardrail = false;

  for (const rf of ruleFiles) {
    totalTokens += rf.estimatedTokens;
    const lower = rf.content.toLowerCase();

    // 1. Legacy .cursorrules deprecation check
    if (rf.format === 'legacy-cursorrules') {
      findings.push({
        severity: 'warning',
        code: 'DEPRECATED_CURSORRULES',
        files: [rf.relativePath],
        message: 'Legacy monolithic .cursorrules file detected.',
        fix: 'Migrate to scoped .cursor/rules/*.mdc files with YAML frontmatter (description, globs, alwaysApply) to reduce context bloat.',
      });
    }

    // 2. .mdc frontmatter validation
    if (rf.format === 'cursor-mdc') {
      const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(rf.content);
      if (!fmMatch) {
        findings.push({
          severity: 'error',
          code: 'MISSING_MDC_FRONTMATTER',
          files: [rf.relativePath],
          message: `${rf.relativePath} is missing required YAML frontmatter (--- description / globs / alwaysApply ---).`,
          fix: 'Add YAML frontmatter with `description`, `globs`, and `alwaysApply` at the top of the .mdc file.',
        });
      } else {
        const fm = fmMatch[1] ?? '';
        if (!/^\s*description\s*:/m.test(fm)) {
          findings.push({
            severity: 'warning',
            code: 'MDC_MISSING_DESCRIPTION',
            files: [rf.relativePath],
            message: `${rf.relativePath} frontmatter lacks a 'description' field used by agents for rule retrieval.`,
            fix: 'Add a 1-sentence `description:` field explaining when this rule applies.',
          });
        }
        if (/globs\s*:\s*\*\*/m.test(fm) && /alwaysApply\s*:\s*true/m.test(fm)) {
          findings.push({
            severity: 'info',
            code: 'MDC_REDUNDANT_ALWAYS_APPLY',
            files: [rf.relativePath],
            message: `${rf.relativePath} sets both broad globs and alwaysApply: true.`,
            fix: 'Scope globs narrowly (e.g. `src/**/*.ts`) and set `alwaysApply: false` unless needed globally.',
          });
        }
      }
    }

    // 3. Single file token bloat
    if (rf.estimatedTokens > 2500) {
      findings.push({
        severity: 'warning',
        code: 'SINGLE_FILE_TOKEN_BLOAT',
        files: [rf.relativePath],
        message: `${rf.relativePath} is ~${rf.estimatedTokens.toLocaleString()} tokens (recommended < 2,500 tokens per rule file to preserve adherence).`,
        fix: 'Split domain-specific rules into glob-scoped .cursor/rules/*.mdc modules and trim prose.',
      });
    }

    // 4. Secret leak scan inside rule files
    for (const sp of SECRET_PATTERNS) {
      if (sp.regex.test(rf.content)) {
        findings.push({
          severity: 'error',
          code: 'SECRET_LEAK_IN_RULES',
          files: [rf.relativePath],
          message: `Potential hardcoded secret (${sp.name}) detected inside ${rf.relativePath}!`,
          fix: 'Remove plaintext credentials immediately, rotate the exposed key, and reference environment variables instead.',
        });
      }
    }

    // 5. Track package manager directives for cross-file contradiction check
    const pmRegexes: Array<[string, RegExp]> = [
      ['pnpm', /\b(?:use|prefer|run|always)\s+pnpm\b|\bpnpm\s+(?:install|run|test)\b/i],
      ['yarn', /\b(?:use|prefer|run|always)\s+yarn\b|\byarn\s+(?:add|test|build)\b/i],
      ['bun', /\b(?:use|prefer|run|always)\s+bun\b|\bbun\s+(?:install|test|run)\b/i],
      ['npm', /\b(?:use|prefer|run|always)\s+npm\b|\bnpm\s+(?:install|run|ci)\b/i],
    ];
    for (const [pm, rx] of pmRegexes) {
      if (rx.test(rf.content) && !new RegExp(`(?:do not|never|avoid|don't)\\s+use\\s+${pm}`, 'i').test(rf.content)) {
        const list = pkgManagersMentioned.get(pm) ?? [];
        list.push(rf.relativePath);
        pkgManagersMentioned.set(pm, list);
      }
    }

    // 6. Track indent style directives
    if (/\b(?:use|prefer|always)\s+tabs\b|\bindent\s+with\s+tabs\b/i.test(rf.content)) {
      const l = indentPrefs.get('tabs') ?? [];
      l.push(rf.relativePath);
      indentPrefs.set('tabs', l);
    }
    if (/\b(?:use|prefer|always)\s+(?:2|4)?\s*spaces\b|\bindent\s+with\s+spaces\b/i.test(rf.content)) {
      const l = indentPrefs.get('spaces') ?? [];
      l.push(rf.relativePath);
      indentPrefs.set('spaces', l);
    }

    // 7. Track mocking directives
    if (/\b(?:never|do not|avoid|don't)\s+mock\b/i.test(rf.content)) {
      const l = mockPrefs.get('no-mock') ?? [];
      l.push(rf.relativePath);
      mockPrefs.set('no-mock', l);
    }
    if (/\b(?:always|must)\s+mock\b/i.test(rf.content)) {
      const l = mockPrefs.get('always-mock') ?? [];
      l.push(rf.relativePath);
      mockPrefs.set('always-mock', l);
    }

    // 8. Check guardrails
    if (/(?:\.env|secret|credential|api[_ -]?key|never commit|sanitize|sql injection)/i.test(lower)) {
      hasSecurityGuardrail = true;
    }
    if (/(?:npm test|pnpm test|pytest|cargo test|go test|vitest|jest|tsc|lint|verify|typecheck)/i.test(lower)) {
      hasVerifyGuardrail = true;
    }

    // 9. Track duplicate instruction lines across files
    for (const rawLine of rf.content.split(/\r?\n/)) {
      const normalized = rawLine.trim().replace(/^[-*]\s+/, '');
      if (normalized.length < 48 || normalized.startsWith('#') || normalized.startsWith('```')) continue;
      const owners = lineOwners.get(normalized) ?? [];
      if (!owners.includes(rf.relativePath)) {
        owners.push(rf.relativePath);
        lineOwners.set(normalized, owners);
      }
    }
  }

  // Contradictions
  if (pkgManagersMentioned.size > 1) {
    const pms = Array.from(pkgManagersMentioned.keys());
    const involved = Array.from(new Set(Array.from(pkgManagersMentioned.values()).flat()));
    findings.push({
      severity: 'error',
      code: 'CONFLICTING_PACKAGE_MANAGERS',
      files: involved,
      message: `Conflicting package manager directives found across rules: ${pms.join(' vs ')}.`,
      fix: `Standardize on a single package manager (matching your lockfile) across ${involved.join(', ')}.`,
    });
  }

  if (indentPrefs.has('tabs') && indentPrefs.has('spaces')) {
    const involved = Array.from(new Set([...(indentPrefs.get('tabs') ?? []), ...(indentPrefs.get('spaces') ?? [])]));
    findings.push({
      severity: 'error',
      code: 'CONFLICTING_INDENTATION',
      files: involved,
      message: 'Conflicting indentation rules found: tabs vs spaces.',
      fix: 'Unify indentation rule and defer formatting details to Prettier / Biome / EditorConfig.',
    });
  }

  if (mockPrefs.has('no-mock') && mockPrefs.has('always-mock')) {
    const involved = Array.from(new Set([...(mockPrefs.get('no-mock') ?? []), ...(mockPrefs.get('always-mock') ?? [])]));
    findings.push({
      severity: 'error',
      code: 'CONFLICTING_MOCKING_POLICY',
      files: involved,
      message: 'Conflicting test mocking directives found: "never mock" vs "always mock".',
      fix: 'Clarify exact boundary (e.g., mock third-party HTTP APIs, use real local DB for integration tests).',
    });
  }

  // Total context budget warning
  if (totalTokens > 4500) {
    findings.push({
      severity: 'warning',
      code: 'TOTAL_CONTEXT_BLOAT',
      files: ruleFiles.map((f) => f.relativePath),
      message: `Combined AI rules total ~${totalTokens.toLocaleString()} tokens, which degrades instruction-following accuracy.`,
      fix: 'Keep global rules under ~2,000 tokens and move framework-specific patterns into glob-scoped .mdc files.',
    });
  }

  if (ruleFiles.length > 0 && !hasSecurityGuardrail) {
    findings.push({
      severity: 'warning',
      code: 'MISSING_SECURITY_GUARDRAIL',
      files: ruleFiles.map((f) => f.relativePath),
      message: 'No security/secret hygiene guardrail detected (e.g. prohibiting committing .env or API keys).',
      fix: 'Add an explicit guardrail forbidding hardcoded secrets, .env commits, and unvalidated external inputs.',
    });
  }

  if (ruleFiles.length > 0 && !hasVerifyGuardrail) {
    findings.push({
      severity: 'warning',
      code: 'MISSING_VERIFICATION_GATE',
      files: ruleFiles.map((f) => f.relativePath),
      message: 'No explicit test/lint/typecheck verification command found in AI rules.',
      fix: 'Document exact commands (e.g., `npm run lint && npm test`) agents must execute before finishing.',
    });
  }

  const duplicated = Array.from(lineOwners.entries()).filter(([, owners]) => owners.length > 1);
  if (duplicated.length >= 2) {
    const involved = Array.from(new Set(duplicated.flatMap(([, o]) => o)));
    findings.push({
      severity: 'info',
      code: 'DUPLICATE_RULES_ACROSS_FILES',
      files: involved,
      message: `${duplicated.length} identical long directives are duplicated across ${involved.join(', ')}.`,
      fix: 'Designate one source of truth (e.g. AGENTS.md) and reference it from CLAUDE.md / Cursor rules to prevent drift.',
    });
  }

  // Score calculation
  let score = ruleFiles.length === 0 ? 50 : 100;
  for (const f of findings) {
    if (f.severity === 'error') score -= 22;
    else if (f.severity === 'warning') score -= 10;
    else score -= 3;
  }
  score = Math.max(0, Math.min(100, score));
  const grade: AuditReport['grade'] =
    score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 55 ? 'D' : 'F';

  const mdLines = [
    `# RuleForge AI Rules Audit — Score: ${score}/100 (Grade ${grade})`,
    '',
    `- **Project:** \`${absRoot}\``,
    `- **Rule files discovered:** ${ruleFiles.length}`,
    `- **Estimated total tokens:** ~${totalTokens.toLocaleString()}`,
    '',
    '## Findings',
    ...(findings.length === 0
      ? ['- All checks passed cleanly! Zero conflicts or missing guardrails detected.']
      : findings.map(
          (f) =>
            `- **[${f.severity.toUpperCase()}] \`${f.code}\`**${f.files.length ? ` (${f.files.join(', ')})` : ''}: ${f.message}\n  - *Fix:* ${f.fix}`,
        )),
  ];

  return {
    projectPath: absRoot,
    score,
    grade,
    totalRuleFiles: ruleFiles.length,
    totalEstimatedTokens: totalTokens,
    files: ruleFiles.map(({ content: _c, ...meta }) => meta),
    findings,
    summaryMarkdown: mdLines.join('\n'),
  };
}

export function detectProjectStack(projectPath: string): ProjectStackReport {
  const absRoot = path.resolve(projectPath);
  const exists = (rel: string) => fs.existsSync(path.join(absRoot, rel));

  const languages = new Set<string>();
  const frameworks = new Set<string>();
  const packageManagers = new Set<string>();
  const testRunners = new Set<string>();
  const linters = new Set<string>();

  if (exists('package.json')) {
    languages.add('JavaScript');
    if (exists('tsconfig.json')) languages.add('TypeScript');
    if (exists('pnpm-lock.yaml')) packageManagers.add('pnpm');
    else if (exists('yarn.lock')) packageManagers.add('yarn');
    else if (exists('bun.lockb') || exists('bun.lock')) packageManagers.add('bun');
    else packageManagers.add('npm');

    try {
      const pkg = JSON.parse(safeReadText(path.join(absRoot, 'package.json'))) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (allDeps.typescript) languages.add('TypeScript');
      if (allDeps.next) frameworks.add('Next.js');
      if (allDeps.react) frameworks.add('React');
      if (allDeps.vue) frameworks.add('Vue');
      if (allDeps.nuxt) frameworks.add('Nuxt');
      if (allDeps.svelte) frameworks.add('Svelte');
      if (allDeps.express) frameworks.add('Express');
      if (allDeps.fastify) frameworks.add('Fastify');
      if (allDeps['@modelcontextprotocol/sdk']) frameworks.add('MCP SDK');
      if (allDeps.tailwindcss) frameworks.add('Tailwind CSS');
      if (allDeps.vitest) testRunners.add('Vitest');
      if (allDeps.jest) testRunners.add('Jest');
      if (allDeps['@playwright/test'] || allDeps.playwright) testRunners.add('Playwright');
      if (allDeps.eslint) linters.add('ESLint');
      if (allDeps['@biomejs/biome']) linters.add('Biome');
      if (allDeps.prettier) linters.add('Prettier');
    } catch {
      // ignore malformed package.json
    }
  }

  if (exists('pyproject.toml') || exists('requirements.txt')) {
    languages.add('Python');
    if (exists('uv.lock')) packageManagers.add('uv');
    else if (exists('poetry.lock')) packageManagers.add('poetry');
    else packageManagers.add('pip');

    const pyContent = exists('pyproject.toml')
      ? safeReadText(path.join(absRoot, 'pyproject.toml'))
      : safeReadText(path.join(absRoot, 'requirements.txt'));
    if (/fastapi/i.test(pyContent)) frameworks.add('FastAPI');
    if (/django/i.test(pyContent)) frameworks.add('Django');
    if (/torch|pytorch/i.test(pyContent)) frameworks.add('PyTorch');
    if (/pytest/i.test(pyContent)) testRunners.add('pytest');
    if (/ruff/i.test(pyContent)) linters.add('Ruff');
    if (/mypy/i.test(pyContent)) linters.add('mypy');
  }

  if (exists('Cargo.toml')) {
    languages.add('Rust');
    packageManagers.add('cargo');
    testRunners.add('cargo test');
    linters.add('clippy');
  }

  if (exists('go.mod')) {
    languages.add('Go');
    packageManagers.add('go mod');
    testRunners.add('go test');
    linters.add('golangci-lint');
  }

  const hasDocker = exists('Dockerfile') || exists('docker-compose.yml') || exists('compose.yaml');
  const hasCiWorkflows = exists('.github/workflows');

  const recommendedGuardrails = [
    'Pin a single package manager matching your repository lockfile.',
    'Require running exact build/lint/test commands before declaring tasks complete.',
    'Forbid committing .env files, plaintext API keys, or destructive git history rewrites.',
    'Keep global always-loaded instructions under 2,000 tokens; use glob-scoped .mdc modules for subfolder rules.',
  ];
  if (frameworks.has('Next.js') || frameworks.has('React')) {
    recommendedGuardrails.push('Enforce explicit server/client component boundaries and prohibit unsafe innerHTML.');
  }
  if (languages.has('Python')) {
    recommendedGuardrails.push('Enforce type annotations and deterministic virtual environment commands.');
  }

  return {
    projectPath: absRoot,
    languages: Array.from(languages),
    frameworks: Array.from(frameworks),
    packageManagers: Array.from(packageManagers),
    testRunners: Array.from(testRunners),
    linters: Array.from(linters),
    hasDocker,
    hasCiWorkflows,
    recommendedGuardrails,
  };
}

export function generateStarterRules(
  projectPath: string,
  targetFormat: 'agents_md' | 'claude_md' | 'cursor_mdc' | 'all' = 'agents_md',
): Record<string, string> {
  const stack = detectProjectStack(projectPath);
  const pm = stack.packageManagers[0] ?? 'npm';
  const testCmd =
    stack.testRunners[0] === 'pytest'
      ? 'pytest'
      : stack.testRunners[0] === 'cargo test'
        ? 'cargo test'
        : stack.testRunners[0] === 'go test'
          ? 'go test ./...'
          : `${pm} test`;

  const coreBody = [
    '# Engineering Agent Rules',
    '',
    '## Stack & Tooling',
    `- **Languages:** ${stack.languages.join(', ') || 'See repository files'}`,
    `- **Frameworks:** ${stack.frameworks.join(', ') || 'Standard library / minimal'}`,
    `- **Package Manager:** Always use \`${pm}\` (do not mix lockfiles).`,
    '',
    '## Mandatory Verification Gate',
    `- Before finishing any code change, run \`${testCmd}\` and verify exit code 0.`,
    '- Run typecheck/lint checks when available and fix all introduced errors.',
    '',
    '## Security & Safety Guardrails',
    '- Never commit `.env`, plaintext API keys, tokens, or credentials to git.',
    '- Never run destructive filesystem or git force-push commands without explicit user confirmation.',
    '- Validate external input at system boundaries and avoid unsafe dynamic evaluation.',
    '',
    '## Code Quality',
    '- Make minimal, scoped edits that match existing project conventions.',
    '- Keep global AI instruction files concise (< 2,000 tokens); place path-specific rules in scoped modules.',
    '',
  ].join('\n');

  const out: Record<string, string> = {};
  if (targetFormat === 'agents_md' || targetFormat === 'all') {
    out['AGENTS.md'] = coreBody;
  }
  if (targetFormat === 'claude_md' || targetFormat === 'all') {
    out['CLAUDE.md'] =
      targetFormat === 'all'
        ? '# CLAUDE.md\n\nFollow all canonical engineering rules in `AGENTS.md` (single source of truth).\n'
        : coreBody;
  }
  if (targetFormat === 'cursor_mdc' || targetFormat === 'all') {
    out['.cursor/rules/core.mdc'] = [
      '---',
      'description: Core repository architecture, verification commands, and security guardrails.',
      'globs: "**/*"',
      'alwaysApply: true',
      '---',
      '',
      coreBody,
    ].join('\n');
  }
  return out;
}

export function validateMcpConfig(configPath: string): McpValidationReport {
  const absPath = path.resolve(configPath);
  const findings: AuditFinding[] = [];

  if (!fs.existsSync(absPath)) {
    return {
      configPath: absPath,
      validJson: false,
      serverCount: 0,
      score: 0,
      findings: [
        {
          severity: 'error',
          code: 'MCP_CONFIG_NOT_FOUND',
          files: [absPath],
          message: `MCP config file not found at ${absPath}.`,
          fix: 'Provide the path to .cursor/mcp.json, .vscode/mcp.json, or claude_desktop_config.json.',
        },
      ],
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(safeReadText(absPath)) as Record<string, unknown>;
  } catch (err) {
    return {
      configPath: absPath,
      validJson: false,
      serverCount: 0,
      score: 0,
      findings: [
        {
          severity: 'error',
          code: 'INVALID_JSON',
          files: [absPath],
          message: `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
          fix: 'Fix JSON formatting (remove trailing commas or syntax errors).',
        },
      ],
    };
  }

  const serversObj = (parsed.mcpServers ?? parsed.servers) as Record<string, Record<string, unknown>> | undefined;
  if (!serversObj || typeof serversObj !== 'object') {
    findings.push({
      severity: 'error',
      code: 'MISSING_MCP_SERVERS_KEY',
      files: [absPath],
      message: 'Config lacks top-level `mcpServers` (or VS Code `servers`) object.',
      fix: 'Wrap server definitions inside `"mcpServers": { ... }`.',
    });
    return { configPath: absPath, validJson: true, serverCount: 0, score: 40, findings };
  }

  const names = Object.keys(serversObj);
  for (const name of names) {
    const srv = serversObj[name];
    if (!srv || typeof srv !== 'object') continue;
    const hasCommand = typeof srv.command === 'string' && srv.command.trim().length > 0;
    const hasUrl = typeof srv.url === 'string' && srv.url.trim().length > 0;
    if (!hasCommand && !hasUrl) {
      findings.push({
        severity: 'error',
        code: 'SERVER_MISSING_TRANSPORT',
        files: [absPath],
        message: `Server "${name}" specifies neither stdio \`command\` nor HTTP/SSE \`url\`.`,
        fix: `Add \`"command"\` + \`"args"\` (stdio) or \`"url"\` (remote HTTP/SSE) to "${name}".`,
      });
    }

    const args = Array.isArray(srv.args) ? srv.args.map(String) : [];
    if (srv.command === 'npx' && args.some((a) => a.endsWith('@latest'))) {
      findings.push({
        severity: 'warning',
        code: 'UNPINNED_NPX_LATEST',
        files: [absPath],
        message: `Server "${name}" executes an unpinned \`@latest\` npm package via npx (supply-chain risk).`,
        fix: `Pin an explicit semver version (e.g. \`pkg@1.0.0\`) for reproducible, safer execution.`,
      });
    }

    const env = srv.env as Record<string, unknown> | undefined;
    if (env && typeof env === 'object') {
      for (const [k, v] of Object.entries(env)) {
        if (typeof v !== 'string') continue;
        const looksSecretKey = /(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL)/i.test(k);
        const isEnvRef = /^\$\{?[A-Za-z0-9_]+\}?$/.test(v.trim()) || v.trim() === '' || /^YOUR_|^<.+>$/.test(v.trim());
        const matchesKnownSecret = SECRET_PATTERNS.some((p) => p.regex.test(v));
        if (matchesKnownSecret || (looksSecretKey && !isEnvRef && v.length >= 12)) {
          findings.push({
            severity: 'error',
            code: 'HARDCODED_MCP_ENV_SECRET',
            files: [absPath],
            message: `Server "${name}" has a hardcoded plaintext secret in \`env.${k}\`.`,
            fix: `Replace literal secret with an environment variable reference (e.g. \`\${${k}}\`) or load via a local secret manager.`,
          });
        }
      }
    }
  }

  let score = 100;
  for (const f of findings) {
    if (f.severity === 'error') score -= 25;
    else if (f.severity === 'warning') score -= 10;
  }
  return {
    configPath: absPath,
    validJson: true,
    serverCount: names.length,
    score: Math.max(0, score),
    findings,
  };
}
