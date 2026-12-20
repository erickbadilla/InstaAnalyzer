# Spec Delta

## ADDED Requirements

### Requirement: Inclusion reconciliation pacing

The includeStory whole-list reconciliation pass SHALL pace its row changes at 150–500 ms
randomized — a variable rhythm, never a fixed interval — reading back every flip's state
before the next change (ADR 0014 amendment; ADR 0013's supervised-execution + read-back
invariants are unchanged). The per-item hideStory action keeps the supervised per-item pace
(browser-agent spec).

#### Scenario: Inclusion pass paces each change

- **WHEN** the includeStory pass flips a row
- **THEN** the next change waits a randomized 150–500 ms delay, and the flip's row state is
  read back (confirmed) before the next change is made