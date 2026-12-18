---
name: comment-discipline
description: Keep code comments lean — no comments that restate the code or duplicate a spec/ADR verbatim. Use when writing or editing code, reviewing code quality, or asked to clean up / audit comments. Defines the wasteful-vs-load-bearing standard, the pointer-to-docs pattern, and an audit procedure for flagging existing waste.
---

# Comment discipline — every comment must earn its tokens

This repo is AI-agent-first: the agent reads the code directly, and the
requirements/rationale live in `openspec/specs/` and `docs/`. A comment that
adds nothing the reader can't already see is pure token cost. Work through
these steps in order.

## 1. The standard — wasteful vs. load-bearing

**Wasteful — do not write these:**

| Kind | Example | Why it's waste |
| --- | --- | --- |
| Restates the code | `// set x to 5` above `x = 5` | The code already says it |
| Narrates the obvious | `// loop over items` above `for (const item of items)` | The code already says it |
| Duplicates a doc verbatim | a comment copying a spec requirement or ADR rationale | The agent can read the spec/ADR — point to it instead |
| Stale/rotted comment | describes behavior the code no longer has | Actively misleading |

**Load-bearing — keep these:**

| Kind | Example |
| --- | --- |
| **Why** (non-obvious decision / workaround) | `// we poll here: the page hydrates ~3.5 s after domcontentloaded` |
| **Gotcha** (breaks if X) | `// role-based: Instagram renames this aria-label often` |
| **Invariant / constraint** | `// never auto-retry — security invariant (ADR 0010)` |
| **Pointer to a doc** | `// Ready = active && loggedIn !== false (design decision 3)` |
| **File header** (the live-DOM map) | the `playwright-agent.mjs` header — never strip it |

## 2. The pointer pattern (for "duplicates a doc")

When a comment would restate a spec requirement, ADR, or doc section, **point
to it instead of copying it**. A pointer costs a few tokens and sends the
reader to the full, current rationale; a copy goes stale and drifts.

- ✅ `// supervised pacing per ADR 0013`
- ❌ `// ADR 0013 says we must pace at 1–3 s randomized per item because …` (copies the ADR)

The knowledge-home map (which doc holds what) is in the `doc-sync` skill.

## 3. Prevention — when writing or editing code

Before writing a comment, ask: **"does this earn its tokens?"**

1. Does it restate what the code already says? → **don't write it.**
2. Does it duplicate a spec/ADR/doc? → **write a pointer instead.**
3. Is it load-bearing (why / gotcha / invariant / pointer)? → **write it.**

When in doubt, lean toward fewer comments. The code is the source of truth for
*what*; the docs are the source of truth for *why*.

## 4. Audit — flagging existing waste

When asked to audit/clean comments (or proactively after a code change if the
user wants it):

1. **Scope it** — `git diff --name-only <base>` for the files changed this
   session, or the file/directory the user names. Don't scan the whole repo
   unless asked.
2. **Read each comment** in the scoped files. For each, categorize:
   - restates the code → wasteful
   - duplicates a spec/ADR/doc → wasteful (replace with a pointer)
   - load-bearing (why / gotcha / invariant / pointer) → keep
3. **Report** the wasteful ones: `file:line`, the comment, and the reason.
4. **Remove** them only after the user confirms (or immediately if they asked
   you to clean up). Never remove load-bearing comments or file headers.

## 5. What NOT to remove

- Load-bearing comments (why / gotcha / invariant / pointer).
- File headers — especially `playwright-agent.mjs` (the live-DOM census;
  AGENTS.md says "read before touching any agent code").
- Comments that point to a doc (they're the cheap navigation aid).
