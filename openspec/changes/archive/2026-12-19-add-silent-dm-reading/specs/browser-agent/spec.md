# Spec Delta

## MODIFIED Requirements

### Requirement: Experimental request interception

The agent SHALL intercept and abort the receipt-recording request when executing an
experimental read-suppression run (`story-viewing` aborts the story view-record; `dm-reading`
aborts the Direct read-receipt). This interception SHALL occur only when the feature is opted in
and the run is consented, and SHALL NOT be used for any other feature or purpose. It does not
authorize stealth, fingerprint spoofing, proxy rotation, or challenge bypass; the Account-safety
requirement is unchanged.

#### Scenario: Interception scoped to story-viewing

- **WHEN** a story-viewing run executes with the feature opted in and the run consented
- **THEN** the agent aborts the story view-record mutation and intercepts no other request

#### Scenario: Interception scoped to dm-reading

- **WHEN** a dm-reading run executes with the feature opted in and the run consented
- **THEN** the agent aborts the Direct read-receipt and intercepts no other request

#### Scenario: No interception outside the feature

- **WHEN** any feature other than story-viewing or dm-reading runs
- **THEN** the agent does not intercept or abort any request