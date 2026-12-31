# ai-providers Specification

## Purpose

Configures the large-language-model endpoints the assistant can talk to — which providers
exist, how each is reached, which wire protocol it speaks, and how its credentials are
protected.

## Requirements

### Requirement: Provider configuration
The system SHALL let the user configure one or more LLM providers. Each provider SHALL record a
base URL, a wire protocol, and a model identifier, and SHALL be selectable for conversations.

#### Scenario: Add a valid provider
- **WHEN** the user saves a provider with a well-formed base URL, a supported protocol, and a model
- **THEN** the provider is stored and appears in the selectable provider list

#### Scenario: Reject an invalid provider
- **WHEN** the user saves a provider whose base URL is missing or malformed
- **THEN** the system rejects it with a clear error and stores nothing

### Requirement: Supported wire protocols
The system SHALL support three LLM wire protocols — OpenAI-compatible chat completions,
Anthropic messages, and Google Gemini content generation — and SHALL form and parse requests
using the protocol recorded on the provider.

#### Scenario: Protocol selects the request shape
- **WHEN** a conversation runs against a provider configured with a given protocol
- **THEN** the request is formed in that protocol's shape and its response is parsed from that shape

### Requirement: API keys are stored as secrets
The system SHALL store each provider's API key under the same credential-storage discipline as
other secrets, SHALL NOT return a stored key through any API read, and SHALL redact keys from
logs and diagnostics.

#### Scenario: Key is never echoed back
- **WHEN** the API returns a saved provider's configuration
- **THEN** the response indicates whether a key is set but never includes the key value

#### Scenario: Key is redacted from logs
- **WHEN** an LLM request runs and produces log or diagnostic output
- **THEN** the provider's API key does not appear in that output

### Requirement: Connection check
The system SHALL let the user test a configured provider's connectivity and report success or a
specific failure reason.

#### Scenario: Reachable provider
- **WHEN** the user runs a connection check against a reachable provider
- **THEN** the system reports the connection succeeded

#### Scenario: Unreachable provider
- **WHEN** the user runs a connection check against a provider that cannot be reached
- **THEN** the system reports a clear failure reason and does not mark the provider usable

### Requirement: Per-conversation provider selection
The system SHALL let the user choose which configured provider a conversation uses, and SHALL
run that conversation's requests against the selected provider.

#### Scenario: Select a provider for a conversation
- **WHEN** the user selects a provider and sends a message
- **THEN** the request is sent to the selected provider's endpoint
