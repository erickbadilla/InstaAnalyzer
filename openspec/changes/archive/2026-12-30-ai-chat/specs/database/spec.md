# Spec Delta

## ADDED Requirements

### Requirement: Assistant data tables
The schema SHALL include normalized tables for the assistant: `llm_providers` (configured LLM
endpoints), `llm_permissions` (assistant permission settings), `chat_conversations`, and
`chat_messages` (assistant conversation history).

#### Scenario: Assistant tables are present
- **WHEN** the schema is migrated
- **THEN** the `llm_providers`, `llm_permissions`, `chat_conversations`, and `chat_messages`
  tables exist

## MODIFIED Requirements

### Requirement: No secrets in ordinary tables

The database SHALL NOT store Instagram passwords, raw authentication tokens, or LLM provider
API keys in ordinary SQLite tables; separate credential and browser-profile storage
abstractions SHALL be used.

#### Scenario: Credential separation

- **WHEN** authentication state is stored
- **THEN** it lives outside the ordinary SQLite tables, with restrictive permissions

#### Scenario: LLM API keys are stored outside ordinary tables

- **WHEN** an LLM provider's API key is stored
- **THEN** it lives outside the ordinary SQLite tables, with restrictive permissions
