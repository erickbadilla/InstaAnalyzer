# Changes — the pending-work surface

Each subdirectory here is one unit of proposed work (an OpenSpec **change**). This is where
"things pending to be developed" live: an agent reads this directory — or runs
`bunx openspec list --changes` — to see what's next. The canonical in-flight list is
`openspec list --changes` (it does not drift, unlike a hand-kept table).

## Lifecycle

1. **Propose** — `bunx openspec new change <name>` (or the `/openspec-propose` skill)
   scaffolds a change with its artifacts: `proposal.md` (why / what changes / capabilities /
   impact), `specs/` (delta requirements), `design.md` (technical approach), and `tasks.md`
   (implementation checklist). The human reviews before any code is written.
2. **Apply** — work through `tasks.md` (the `/openspec-apply-change` skill). The checkboxes
   are the resume state; every `tasks.md` ends with a **Resume notes** section for
   cold-session recovery (a repo rule in `openspec/config.yaml`).
3. **Archive** — `bunx openspec archive <name>` (or `/openspec-archive-change`) moves the
   change to `changes/archive/<date>-<name>/` and merges its `specs/` deltas into the main
   `openspec/specs/`. Then run the `doc-sync` skill to sync the periphery (ADR index,
   feasibility, security review, architecture, CLAUDE.md module-status table) — archive
   only merges spec deltas, it does not touch those.

## Validation

`bunx openspec validate --all --strict` checks every spec and in-flight change. Run it
before declaring docs work done (the `verify` skill wires this in).

## Relationship to the old `docs/plans/`

This directory replaces `docs/plans/` (retired 2026-12-07). A change's `tasks.md` + Resume
notes carry the same cold-session-resume discipline the old plan files did.