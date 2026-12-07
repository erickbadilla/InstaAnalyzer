---
name: plan
description: Write a durable implementation plan to docs/plans/ BEFORE starting non-trivial multi-step work. Use whenever a task spans more than a few edits (new feature, refactor across packages, browser-agent change, migration) or the user says "plan this". The plan file has step checkboxes and a resume section so a failed or interrupted session can be picked up cold from the file alone. Update it as steps complete; it is the hand-off artifact between sessions.
---

# Plan — a resumable plan file in docs/plans/

Sessions die: context runs out, the Bash classifier flaps, the user closes the
terminal mid-run. The plan file is the recovery mechanism — a fresh session
reads it and continues exactly where the last one stopped. A plan that only
lives in conversation context is a plan you lose.

## 1. When to write a plan file

Write one **before** the first code change when ANY of these hold:

- The work touches more than one package/app, or more than ~5 files.
- It has ordered phases that depend on each other (migration → domain → api → dashboard).
- It changes browser-agent behavior (census, selectors, supervised-run flows).
- The user asked to plan it, or you are about to use plan mode / propose a multi-step approach.

Skip the file for single-edit fixes, pure questions, and markdown-only doc
changes. When in doubt, write it — the file costs nothing and the failure it
prevents is expensive.

## 2. Where and how

- Path: `docs/plans/YYYY-MM-DD-<short-slug>.md` (today's date; slug matches the
  feature, e.g. `2026-12-07-block-module.md`).
- One plan file per unit of work. Do not stack unrelated plans in one file.
- Add a row to `docs/plans/README.md` (the index): date, slug, one-line
  summary, **status**.

## 3. The template

```markdown
# <Title>

- **Date:** YYYY-MM-DD
- **Status:** planned | in-progress | done | abandoned
- **Plan mode / session note:** <optional one-liner about why>

## Goal

<One paragraph: what ships when this is done, and what "done" means.>

## Constraints

<Security invariants, ADR boundaries, spec §s, anything a cold reader must
not violate. Cite them — don't restate them.>

## Steps

- [ ] 1. <imperative, verifiable step> — `packages/foo/src/bar.ts`
- [ ] 2. <step> — <files>
- [ ] 3. Run gate; then `doc-sync`; then commit-ready report.

Every step: one checkbox, imperative voice, names the files it touches, and is
small enough to complete inside one session. A step you cannot check off is a
step that wasn't done — the checkboxes ARE the resume state.

## Verification

- Targeted checks: <what `verify` will run for this change>
- Full gate expected at the end.

## Resume notes

<Appended when a session stops before the end. What was just attempted, what
the next session should do FIRST, anything discovered that changed the plan.
A cold session reads this section first — write it for a stranger who knows
nothing about this conversation.>
```

## 4. Keeping it live (the discipline)

- **Write it first, work second.** Create the file before the first edit of
  the work — not after, not when done.
- **Check the box in the same tool turn that completes the step.** A
  half-checked plan is worse than no plan: it lies to the next session.
- **If you deviate from the plan mid-flight**, amend the file (add/remove
  steps) in the same session — the plan describes the work as it is actually
  being done, not as it was imagined.
- **If the session is failing** (repeated flaps, confusion, running out of
  context), write the Resume notes section and stop. That is a success, not a
  failure — the next session picks up cleanly.
- When the work is done: flip Status to `done`, and the durable outcome goes
  to its home docs via `doc-sync` (the plan file is the *process* record, not
  the place feature docs live).

## 5. Resuming from a plan file

When a user points at a plan file (or asks to continue prior work):

1. Read `docs/plans/README.md` for the status landscape.
2. Read the plan file end to end — Resume notes first if present.
3. Verify its "Steps" against the actual tree (`git status`, read the files it
   names) before trusting it — the code may have moved.
4. Continue from the first unchecked step; update the file as you go.

## 6. Gate

The plan file itself is markdown — no gate to write it. The work it describes
gets gated through the `verify` skill like any other change.