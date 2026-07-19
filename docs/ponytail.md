# Ponytail in Neo

We use **[DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail)** so coding agents plan simply and avoid over-building.

## What it does

Before implementing or “fixing,” the agent must climb this ladder:

1. Need this at all? (YAGNI)  
2. Already in the repo? Reuse.  
3. Stdlib?  
4. Platform native?  
5. Existing dependency?  
6. One line?  
7. Only then: minimum that works.

## Installed in this repo

| Path | Agent |
|------|--------|
| `AGENTS.md` | Grok Build, Codex, Amp, Jules, generic |
| `.cursor/rules/ponytail.mdc` | Cursor |
| `.github/copilot-instructions.md` | GitHub Copilot |
| `CLAUDE.md` (pointer) | Claude Code |

## Optional: full plugin host install

If you use Claude Code / Codex CLI (not just rules files):

```text
/plugin marketplace add DietrichGebert/ponytail
/plugin install ponytail@ponytail
```

```bash
codex plugin marketplace add DietrichGebert/ponytail
codex plugin add ponytail@ponytail
```

Default mode: `full`. Env: `PONYTAIL_DEFAULT_MODE=lite|full|ultra|off`.

## Neo-specific constraint

Secrets and site catalogs: **`.env` / `NEO_CATALOG_JSON` only** — no hardcoded API keys or brand URL lists in source.
