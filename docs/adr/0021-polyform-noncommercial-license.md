# ADR 0021: PolyForm Noncommercial license

- **Status:** accepted
- **Date:** 2026-12-02

## Context

The project had no license file and no `license` field, which means the default legal position
— all rights reserved — applied. The owner wants the code **free to use but not free to gain
any form of money from**: anyone may use, modify, and share it for non-commercial purposes
(personal use, hobby projects, charitable/educational institutions), but may not sell the
software, distribute it for profit, or derive any financial benefit from it. No license file
existed to make that boundary explicit.

## Decision

- The project is licensed under **PolyForm Noncommercial 1.0.0** (canonical text from the SPDX
  license list, `LICENSE` at the repo root; `license: PolyForm-Noncommercial-1.0.0` in
  `package.json`; a License section in the README).
- Copyright line: `Copyright (c) 2026 Erick Badilla` — the copyright holder is the owner;
  adjust if the project is ever contributed to or transferred.
- The license permits non-commercial use, modification, and distribution; commercial use
  requires a separate license from the copyright holder. It is not OSI-approved — that is
  accepted, since no OSI license expresses "free but non-commercial".

## Alternatives considered

1. **Commons Clause** (MIT/Apache + a no-commercial clause). Rejected: not OSI-approved and
   awkward to combine with an OSI grant; PolyForm Noncommercial is purpose-built for exactly
   this split and reads cleaner for a single-author project.
2. **Business Source License (BSL).** Rejected: free for non-production use but converts to an
   OSI license after a delay — wrong shape for a permanent "no commercial use" boundary.
3. **CC BY-NC 4.0.** Rejected: a content license, not designed for software; its "adaptations"
   terms read awkwardly for code.
4. **AGPL / GPL.** Rejected: both allow commercial use — the wrong direction entirely.
5. **No license (all rights reserved).** Rejected: the owner explicitly wants free non-commercial
   use; silence is not "free to use".

## Consequences

- Anyone may use, modify, and share the code for non-commercial purposes; commercial use
  requires a separate license from the copyright holder. The README License section states this
  in plain language.
- Enforcement is weak — non-commercial licenses are a legal boundary, not a technical lock.
  The license is primarily about making the terms explicit and legally binding, not about
  preventing misuse.
- The boundary is "commercial use" as defined by the license (any use where the user derives
  financial benefit). If internal corporate use should be allowed, that is a different license
  and would need to be decided deliberately — it is not what this ADR grants.
