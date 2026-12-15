# Spec Delta

## ADDED Requirements

### Requirement: Experimental request interception

The agent SHALL intercept and abort the story view-record mutation when executing an
experimental `story-viewing` run. This interception SHALL occur only when the feature is opted
in and the run is consented, and SHALL NOT be used for any other feature or purpose. It does
not authorize stealth, fingerprint spoofing, proxy rotation, or challenge bypass; the
Account-safety requirement is unchanged.

#### Scenario: Interception scoped to story-viewing

- **WHEN** a story-viewing run executes with the feature opted in and the run consented
- **THEN** the agent aborts the view-record mutation and intercepts no other request

#### Scenario: No interception outside the feature

- **WHEN** any non-story-viewing feature runs
- **THEN** the agent does not intercept or abort any request