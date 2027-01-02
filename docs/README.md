# InstaAnalyzer documentation map

One-page index: what question each document answers, when to read it, who maintains it.
**The session entry point is `AGENTS.md`** (the agent-neutral orientation map; Claude Code
reads it through the thin `CLAUDE.md` adapter) — start there, then come here for the doc you
need. This repo is developed AI-first with [OpenSpec](https://github.com/Fission-AI/OpenSpec):
requirements live in small per-capability specs, pending work lives as change proposals.

## The AI-first loop (OpenSpec)

| You want to… | Read / run |
| --- | --- |
| See what's pending | `bunx openspec list --changes` (or `openspec/changes/`) |
| Read current requirements for a feature | `openspec/specs/<capability>/spec.md` |
| Propose new work | `bunx openspec new change <name>` or `/openspec-propose` |
| Implement a change | `/openspec-apply-change` (works through `tasks.md`) |
| Finalize a change | `bunx openspec archive <name>` → then run `doc-sync` |

## Where each kind of answer lives

| Question | Document | Maintained by |
| --- | --- | --- |
| What are the current requirements for X? | `openspec/specs/<capability>/spec.md` | OpenSpec archive + `doc-sync` |
| Why was decision Y made? | `docs/adr/NNNN-*.md` (index `docs/adr/README.md`) | `doc-sync` (new ADR per decision) |
| What does Instagram allow / how does page Z behave? | `docs/feasibility/instagram-capabilities.md`; live-DOM census in the `playwright-agent.mjs` file header | `live-probe` + `doc-sync` |
| What's the system shape (processes, data model, state machines)? | `docs/architecture/README.md` | `doc-sync` |
| What's the security posture / accepted risks? | `docs/security/review.md` | `doc-sync` |
| What stack/version constraints apply? | `docs/feasibility/stack-integrations.md` | `doc-sync` |
| What's pending to be developed? | `openspec/changes/` | the change workflow (`/openspec-propose` → apply → archive) |
| Project constraints for OpenSpec artifacts | `openspec/config.yaml` | this repo |
| How do I orient at session start? | `AGENTS.md` | this repo |

## Capability specs (`openspec/specs/`)

Run `bunx openspec list --specs` for the live inventory. Current capabilities:

`account-tracking` · `ai-chat` · `ai-permissions` · `ai-providers` · `ai-tools` ·
`analytics` · `api-security` · `auth-sessions` · `block-unblock` · `browser-agent` ·
`cli` · `close-friends` · `dashboard` · `data-collection` · `database` · `dm-reading` ·
`follower-movement` · `growth-analytics` · `mobile-pwa` · `operations` · `remote-access` ·
`story-privacy` · `story-tray-scan` · `story-viewing` · `testing` · `unfollow` · `watchtower`

Each is `openspec/specs/<capability>/spec.md` — a Purpose, SHALL requirements, and
WHEN/THEN scenarios. **Read the one for your area, not the whole tree.**

## Historical / frozen

- `docs/spec.md` — the original 2,222-line specification, **frozen 2026-12-07** (superseded
  by `openspec/specs/`). Kept so `§N` citations in ADRs still resolve. **Do not update.**
- `docs/modern-web-guidance-review.md` — the completed dashboard modernization audit.

## Retired

- `docs/plans/` and the `plan` skill — replaced by `openspec/changes/` (2026-12-07). A
  change's `tasks.md` + Resume notes carry the same cold-session-resume discipline.