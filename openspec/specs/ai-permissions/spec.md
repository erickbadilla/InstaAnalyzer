# ai-permissions Specification

## Purpose

Decides what each large-language-model interaction is allowed to see and do — a layered
permission model the user configures and the server enforces, so the user controls which LLM
reaches which data and which actions.

## Requirements

### Requirement: Permission layers and precedence
The system SHALL evaluate permissions across three layers — a global baseline, per-surface
overrides, and per-provider overrides — where the most specific applicable layer wins. An
override SHALL be able to expand or restrict access relative to a less specific layer.

#### Scenario: Most specific layer wins
- **WHEN** a provider override exists for a capability
- **THEN** that override determines access, ahead of any surface or global setting

#### Scenario: Fall-through to a less specific layer
- **WHEN** no override is set at the provider or surface layer for a capability
- **THEN** the global baseline determines access

### Requirement: Permission scopes
The system SHALL define permission scopes in three groups: read data (analytics, relationship
lists, profile lookup, snapshot deltas, operations, privacy lists, tracked targets), sensitive
reads (direct messages, story media), and actions (scans, browser session, local deletes,
Instagram-change proposals).

#### Scenario: Granted scope is accessible
- **WHEN** a scope is granted for an interaction
- **THEN** the corresponding data or action is available to that interaction

#### Scenario: Denied scope is not accessible
- **WHEN** a scope is denied for an interaction
- **THEN** the corresponding data or action is not available to that interaction

### Requirement: Per-surface configuration
The system SHALL configure permissions independently per interaction surface, so the in-app
assistant and any other surface can hold different effective permission sets.

#### Scenario: Surfaces differ
- **WHEN** the in-app assistant and another surface are granted different scopes
- **THEN** each surface enforces its own effective permission set

### Requirement: Per-provider configuration
The system SHALL allow permission overrides to be configured per provider, so each provider
(model) can hold a different effective permission set than the global baseline. A provider
override SHALL expand or restrict access relative to the less specific layers, and SHALL be
clearable — clearing a provider override falls the scope back to the surface or global layer.

#### Scenario: Provider override expands access
- **WHEN** a provider override grants a scope the global baseline denies
- **THEN** interactions running against that provider may access the scope

#### Scenario: Clearing a provider override falls back
- **WHEN** a provider override for a scope is cleared
- **THEN** the scope's effective grant resolves from the less specific layer

### Requirement: Conservative defaults
On a fresh install the system SHALL start from a conservative permission set: read data and
scans enabled; direct messages, story media, browser session, local deletes, and
Instagram-change proposals disabled.

#### Scenario: Fresh install defaults
- **WHEN** the application has no user-configured permissions
- **THEN** read data and scans are allowed, and sensitive reads, browser session, local deletes,
  and Instagram-change proposals are denied

### Requirement: Presets and granular control
The system SHALL offer permission presets that populate the scope toggles, and SHALL allow
granular per-scope overrides on top of a preset.

#### Scenario: Apply a preset
- **WHEN** the user applies a preset
- **THEN** the scope toggles are set to the preset's values

#### Scenario: Override one scope
- **WHEN** the user changes a single scope after applying a preset
- **THEN** that scope differs from the preset while the others keep the preset's values

### Requirement: Server-side enforcement
The system SHALL enforce permissions server-side at the point of data access and tool
execution, not in the interface. A denied access SHALL return an explicit refusal rather than
fail silently.

#### Scenario: Denied tool call is refused
- **WHEN** a tool call requests a scope that is denied for the interaction
- **THEN** the system returns a clear refusal naming the denied capability

#### Scenario: Enforcement does not depend on the interface
- **WHEN** a request reaches the server without going through the assistant interface
- **THEN** the server still applies the effective permissions and refuses denied access
