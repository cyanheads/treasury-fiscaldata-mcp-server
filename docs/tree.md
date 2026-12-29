# treasury-fiscaldata-mcp-server - Directory Structure

Generated on: 2026-12-29 17:52:13

```text
treasury-fiscaldata-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── idea.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── generate-catalog.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   ├── tree.ts
│   └── verify-catalog.ts
├── skills/
│   └── treasury-fiscaldata-guide/
│       ├── references/
│       │   └── sql-analysis.md
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── dataframe-describe.tool.ts
│   │       │   ├── dataframe-drop.tool.ts
│   │       │   ├── dataframe-query.tool.ts
│   │       │   ├── get-debt.tool.ts
│   │       │   ├── get-exchange-rates.tool.ts
│   │       │   ├── get-interest-rates.tool.ts
│   │       │   ├── get-yield-curve.tool.ts
│   │       │   ├── list-datasets.tool.ts
│   │       │   └── query-dataset.tool.ts
│   │       ├── date-mode.ts
│   │       ├── endpoint-fetcher.ts
│   │       ├── exchange-selection.ts
│   │       ├── markdown-encoding.ts
│   │       ├── name-list.ts
│   │       ├── published-name.ts
│   │       └── staging-notice.ts
│   ├── services/
│   │   ├── canvas-bridge/
│   │   │   ├── canvas-bridge.ts
│   │   │   └── table-name-key.ts
│   │   ├── fiscal-data/
│   │   │   ├── catalog.json
│   │   │   ├── datasets.ts
│   │   │   ├── date-input.ts
│   │   │   ├── debt-coverage.ts
│   │   │   ├── fiscal-data-service.ts
│   │   │   ├── superseded-endpoints.ts
│   │   │   └── types.ts
│   │   └── yield-curve/
│   │       └── yield-curve-service.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   ├── node-env.test.ts
│   │   └── server-config.test.ts
│   ├── helpers/
│   │   ├── fiscal-data-upstream.ts
│   │   ├── markdown-read-back.ts
│   │   ├── node-executable.ts
│   │   └── yield-feed.ts
│   ├── prompts/
│   ├── resources/
│   ├── scripts/
│   │   ├── build.test.ts
│   │   ├── clean-mcpb.test.ts
│   │   ├── dependency-check.test.ts
│   │   ├── lint-packaging.test.ts
│   │   └── verify-catalog.test.ts
│   ├── services/
│   │   ├── canvas-bridge.test.ts
│   │   ├── date-input.test.ts
│   │   ├── fiscal-data-service.test.ts
│   │   └── yield-curve-service.test.ts
│   └── tools/
│       ├── dataframe-describe.tool.test.ts
│       ├── dataframe-drop.tool.test.ts
│       ├── dataframe-query.tool.test.ts
│       ├── date-mode.test.ts
│       ├── get-debt.tool.test.ts
│       ├── get-exchange-rates.tool.test.ts
│       ├── get-interest-rates.tool.test.ts
│       ├── get-yield-curve.tool.test.ts
│       ├── list-datasets.tool.test.ts
│       ├── markdown-encoding.test.ts
│       ├── published-name.test.ts
│       ├── query-dataset.tool.test.ts
│       └── wire-contract.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── knip.jsonc
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
