---
name: doc-sync
description: Sync project docs with what the code now does. Use after completing any feature, architectural decision, security change, browser-automation work, or `openspec archive` — it maps the change to the right documents (openspec/specs/, docs/adr/, docs/security/, docs/feasibility/, docs/architecture/, the playwright-agent.mjs file header, the CLAUDE.md module-status table, docs/README.md, the root README.md), decides update-vs-new, and verifies the docs agree with each other and with the code.
---

# Doc sync — keep the documentation consistent with the change

The repo's docs are how context survives across sessions; they rot when a change
lands and its documents don't. Work through these steps in order.

## 1. Classify the change

List what actually changed (new capability, changed boundary, new decision, new
live-Instagram finding, new bound/timing, gotcha, data-model shape). A single
change often hits several classes.

## 2. Map each class to its home document

| Change class | Update |
| --- | --- |
| New architectural decision with real alternatives (runtime, process shape, a capability boundary shift) | **New** `docs/adr/NNNN-short-slug.md` (next number; status `accepted`/`proposed`; date = today) **+ a row in the `docs/adr/README.md` index** |
| A decision that narrows/replaces an existing ADR's boundary | New ADR that names what it supersedes **+** a `_Superseded in part by ADR NNNN…_` note in the old ADR **+** the index statuses (supersession is always written both ways) |
| User-visible behavior, feature scope, consent wording, acceptance criteria, verification tiers | `openspec/specs/<capability>/spec.md` — the relevant `### Requirement:`. Scoped work travels as an OpenSpec change (its `specs/` deltas merge into the spec on `openspec archive`); small fixes amend the requirement in place. **Never edit the frozen `docs/spec.md`** |
| New live-Instagram finding (page layout, hydration timing, what the UI does/doesn't expose) | `docs/feasibility/instagram-capabilities.md` (keep entries dated and marked live-verified) **+** if the browser agent acts on it: the **`packages/infrastructure/src/browser/playwright-agent.mjs` file header** (the live-DOM census) |
| New security invariant, accepted risk, attack surface, message/redaction path | `docs/security/review.md` |
| New table/enum/state machine/process/layer | `docs/architecture/README.md` (ERD + the matching section) |
| New gotcha, new entry point/tool | `CLAUDE.md` |
| Module implemented / pending / removed | **CLAUDE.md module-status table** — pending rows link their `openspec/changes/<name>/` |
| New doc home, new capability spec, new workflow surface | `docs/README.md` (the index) |
| User-visible feature scope, install/commands, security summary, volatile counts (tests, ADRs) | Root `README.md` — feature list ↔ CLAUDE.md module-status table; ADR count ↔ `docs/adr/README.md` index; commands ↔ `apps/cli/src/index.ts` |
| Internal refactor that changes no decision, boundary, or behavior | **No docs** — fix code and tests only |

When a topic already exists in a document, **amend it in place**; create a new
document only for a genuinely new decision (ADR) or an unbounded, growing topic
(a doc section, not a doc file, usually).

## 3. Apply the edits with these rules

- **Numbers must agree everywhere.** Bounds, caps, pacing (e.g. "500 toggles",
  "1–3 s", "6 h") appear in spec, security review, ADRs, CLAUDE.md **and** the
  agent code. After changing one, grep the others:
  `grep -rn "<value or term>" openspec/specs/ docs/ CLAUDE.md packages/infrastructure/src/browser/playwright-agent.mjs`
- **Supersession is bidirectional** and the ADR index statuses must match the
  status lines in the ADR files.
- Capability specs state the **current truth** — amend the requirement in place; the
  change's archive folder (`openspec/changes/archive/`) and the ADRs carry the history.
  The frozen `docs/spec.md` keeps its append-only amendment pattern but is **never edited**.
- **After `openspec archive`**, sync the periphery yourself — archive only merges spec
  deltas; it does not touch ADRs, feasibility, the security review, architecture,
  CLAUDE.md, or docs/README.md.
- New browser behavior: the agent file header is the source of truth for
  live-DOM facts — update it in the same session as the probes that found them.
- Fix links as you go (a `../adr/` reference needs `docs/adr/README.md` to exist).

## 4. Verify consistency (checklist)

- [ ] Every changed document was found by searching where a reader of that area would look (the CLAUDE.md "Read before working on…" map).
- [ ] ADR index rows ↔ ADR file statuses/titles match.
- [ ] No document contradicts another (read the touched sections side by side, esp. the story-privacy / close-friends specs vs ADR 0013/0014/0015 vs the security review).
- [ ] CLAUDE.md module-status table ↔ `openspec/specs/` + `bunx openspec list --changes` agree (pending rows link their change).
- [ ] Root `README.md` ↔ CLAUDE.md module-status table ↔ ADR index agree (feature list, ADR count, commands, test count).
- [ ] `bunx openspec validate --all --strict` passes.
- [ ] The frozen `docs/spec.md` was not edited.
- [ ] All numbers in §3 grep identically across docs and code.
- [ ] Relative links resolve (open the files they point to).

## 5. Gate

Markdown-only doc changes need **no gate run**. If the session also changed code,
run the full gate (see CLAUDE.md) — docs and code together, one verification.

If docs and code disagree and you can't tell which is right: `openspec/specs/` is the
source of truth for *requirements*, the ADRs for *decisions*, the agent file header for
*live-DOM facts*. Surface the conflict to the user rather than guessing which to change.
