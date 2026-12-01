# ADR 0018: Product rename to InstaAnalyzer

- **Status:** accepted
- **Date:** 2026-12-01

## Context

The product was renamed from Instagram Privacy Manager (`@igpm/*`) to InstaAnalizer on 2026-12-01
(spec amendment), but "Analizer" is a misspelling of "Analyzer". The name is user-visible in the
README, spec, dashboard title, i18n strings, and CLI output, and the workspace package scope
(`@instaanalizer/*`) appears in every import specifier across the workspace.

## Decision

- The product name is **InstaAnalyzer** on every user-visible and documentation surface.
- The workspace package scope is `@instaanalyzer/*`; all import specifiers follow.
- The project folder is renamed to `InstaAnalyzer` to match.
- **Nothing on the user's disk changes** (ADR 0007): the data directory
  (`instagram-privacy-manager`), the database file (`instagram-privacy.db`), the `IGPM_*`
  environment variables, and the session header/cookie (`x-igpm-session` / `igpm_session`)
  are untouched, so existing installations keep their data and their live session.
- `bun.lock` is regenerated (`bun install`) to reflect the new package names; it is a
  workspace-internal artifact, not user-visible.

## Alternatives considered

1. **Keep the misspelling.** Rejected: the name is the product's identity and appears in the
   dashboard title and CLI output; fixing it is cheap while the project is local and unpublished.
2. **Rename the on-disk artifacts too.** Rejected (ADR 0007): it would orphan existing
   installations' data and invalidate live sessions for no benefit.

## Consequences

- Existing installations are unaffected: data directory, database, environment variables, and
  session cookie are unchanged; a running app keeps working after an in-place update.
- The `IGPM_*` environment-variable prefix and the `igpm_session` cookie name are historical
  artifacts of the former "Instagram Privacy Manager" name; they are kept for compatibility
  (ADR 0007) and documented as such.
