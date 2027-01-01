---
name: source-command-setup
description: Check Grok Build installation and authentication.
disable-model-invocation: true
---

# Grok setup

Read [the shared runtime contract](../../references/codex-runtime.md), then run `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs setup --json` as specified in that contract. Present all checks faithfully, including `availableModels`, `defaultModel`, and `planUsage` (when `planUsage.available` is false, say the remaining usage cannot be shown here and can be checked with `/usage` inside grok). If Grok is missing, use the install guidance from the helper; if agent stdio is unavailable, suggest grok update; if authentication is missing, preserve its login guidance. Do not install or authenticate automatically. The stop-time review gate (`reviewGateEnabled`) works only in Claude Code, so do not offer it here.
