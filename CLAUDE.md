@AGENTS.md

## Claude Code specifics

The orientation map lives in **`AGENTS.md`** — the canonical, agent-neutral source that
OpenCode, Codex, Copilot CLI, Cursor/Grok, Qwen, Zed, and others read by default. This file
is a thin Claude Code adapter: the `@AGENTS.md` import above pulls in the full map, and only
the notes below (which apply to Claude Code's own tools) live here. Do not duplicate
`AGENTS.md` content into this file — it would drift.

- The Bash safety classifier in this environment flaps intermittently: batch Bash
  calls, do Read/Edit work while it's down, retry later. A "completed" background
  gate that finished in seconds is a fast-fail — read its log.
- `cd` in any command moves the session cwd for subsequent commands (background
  ones included) — run the gate with an explicit `cd` to the repo root.
