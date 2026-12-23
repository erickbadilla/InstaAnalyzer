---
description: "Run the right checks for the changes made in this session. Use before declaring any code change complete — picks the targeted test/typecheck/build scope for what actually changed, then runs the full gate (typecheck + lint + test + build) as the final word, with the repo's cwd, log, and flaky-classifier discipline. Markdown-only changes skip the gate entirely; changes under `openspec/` run `bunx openspec validate --all --strict` even when docs-only."
---

Load the `verify` skill using the skill tool and follow its instructions.
