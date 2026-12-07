# Plans — resumable implementation plans

Each file here is a durable plan for one unit of work, written **before** the
work starts (see `.claude/skills/plan/SKILL.md` for the discipline). The
checkboxes are the resume state: a session that dies mid-task is recovered by
reading the plan file — Resume notes first — and continuing from the first
unchecked step.

Plan files are process records. Once a plan is `done`, its durable outcome
lives in the home documents (spec, ADR, feasibility, architecture, security
review) via the `doc-sync` skill — not in the plan file.

| Date | Plan | Summary | Status |
| --- | --- | --- | --- |