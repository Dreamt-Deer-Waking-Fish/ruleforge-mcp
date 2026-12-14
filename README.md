# RuleForge MCP (`ruleforge-mcp`)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-dreamt-deer-waking-fish-ruleforge-mcp-aaddfd8c/badge.svg)](https://www.tensorblock.co/mcp/servers/github-dreamt-deer-waking-fish-ruleforge-mcp-aaddfd8c)

**Audit `.cursor/rules`, `CLAUDE.md`, `AGENTS.md`, and `mcp.json` for contradictory directives, token bloat, missing security/verification guardrails, broken `.mdc` frontmatter, and leaked secrets.**

![RuleForge 2026 Production AI Engineering Kit](./assets/cover_ruleforge_ai_kit.png)

Works as both a **Model Context Protocol (MCP) server** (Cursor, Claude Code, Claude Desktop, Windsurf, Antigravity, VS Code) and a **zero-config CI CLI** (`--audit`). **100% local, zero telemetry, zero API keys required.**

## Exposed MCP Tools

| Tool | Description |
| :--- | :--- |
| `audit_ai_rules` | Scans `.cursor/rules/*.mdc`, `.cursorrules`, `CLAUDE.md`, `AGENTS.md`, `.windsurfrules`, `.clinerules`, and Copilot instructions. Flags conflicting package managers (`pnpm` vs `npm`), conflicting indentation/mocking policies, token bloat (>4,500 tokens), broken `.mdc` frontmatter, missing security/test gates, duplicates, and accidental secret leaks. Returns a 0–100 Health Score. |
| `detect_project_stack` | Inspects manifests & lockfiles (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, Docker, CI) to detect exact stack, package manager, test runner, and recommended guardrails. |
| `generate_starter_rules` | Generates clean, conflict-free starter `AGENTS.md`, `CLAUDE.md`, or `.cursor/rules/core.mdc` tailored to your detected stack. |
| `validate_mcp_config` | Audits `.cursor/mcp.json`, `.vscode/mcp.json`, or `claude_desktop_config.json` for invalid JSON, missing transports, hardcoded plaintext secrets in `env`, and unpinned `@latest` npx risks. |

## Quick Setup (`mcp.json`)

Build locally or run from a clone:

```bash
git clone https://github.com/Dreamt-Deer-Waking-Fish/ruleforge-mcp.git
cd ruleforge-mcp
npm install && npm run build
```

Add to your **Cursor** (`.cursor/mcp.json`), **Claude Desktop**, **Windsurf**, or **Antigravity** MCP config:

```json
{
  "mcpServers": {
    "ruleforge": {
      "command": "node",
      "args": ["/absolute/path/to/ruleforge-mcp/dist/index.js"]
    }
  }
}
```

### Standalone CLI / CI Mode

```bash
node dist/index.js --audit .
node dist/index.js --audit . --json
```

Exits with code `1` if any `error`-severity conflict or secret leak is detected — ideal for pre-commit hooks and GitHub Actions!

## Optional Pro Pack — 2026 Production AI Engineering Kit (¥29.90 / ~$4.30 USD)

The **`ruleforge-mcp`** server & CLI are 100% free and MIT-licensed. If your team wants battle-tested, conflict-free rule suites and fault-tolerant workflow templates ready to drop into production on Day 1, grab the optional offline companion bundle (**`ruleforge-ai-kit-v1.zip`**):

- **12 Complete Production Stack Rule Suites** (each pre-audited 100/100 by `ruleforge-mcp` with `.cursor/rules/*.mdc`, `CLAUDE.md`, and `AGENTS.md`): Next.js 15 + TS + Tailwind, FastAPI + Pydantic, React + Vite + Vitest, Go Microservices, Rust + Tokio, PyTorch ML Research, Vue 3 + Nuxt, Django + Postgres, Node/Express + Prisma, Flutter/Dart, Obsidian/VS Code Extension, Docker + Terraform DevOps.
- **6 Fault-Tolerant Production Dify / Coze / n8n Workflow JSONs** (valid importable JSON with retry backoff, model fallback routing, schema validation, and human escalation branches).
- **`mcp.json` Production Starter Kit** (Cursor, Claude Desktop, Windsurf, VS Code, Antigravity + secret-safe env templates) + **Zero-CDN Offline Rule Composer Studio (`HTML`)**.
- **Get the optional Pro Pack:** [2026 Production AI Engineering Kit (Xiaostarfire)](https://xiaostarfire.com/creators/novadev-studio/products/ruleforge-ai-kit-v1/)
- *International buyers: click `EN` (top-right on the checkout page) to pay via Stripe Credit/Debit Card (guest checkout, no account required). CN buyers can pay directly via WeChat Pay or Alipay.*

## License

MIT License. See [LICENSE](./LICENSE).
