# ai-chat Specification

## Purpose

The in-app assistant — a chat interface the user reaches from any screen to ask questions about
their data, backed by a configured LLM and the tool set the permission model exposes.

## Requirements

### Requirement: Conversation and streaming
The system SHALL let the user hold a conversation with the assistant and SHALL stream the
assistant's response incrementally as it is generated.

#### Scenario: Response streams
- **WHEN** the user sends a message
- **THEN** the assistant's response appears incrementally rather than only when complete

#### Scenario: Stream survives a slow response
- **WHEN** the model takes a long time before its first token or between deltas
- **THEN** the stream stays open and delivers the full response rather than erroring out mid-stream

### Requirement: Assistant uses permitted tools
During a conversation the assistant SHALL invoke tools to retrieve data and perform actions,
using only the tools the permission model exposes for the interaction.

#### Scenario: Tool retrieves data
- **WHEN** the assistant needs data to answer a question
- **THEN** the assistant invokes a permitted tool and uses its result in the answer

### Requirement: Global assistant widget
The system SHALL provide the assistant as a global widget reachable from every screen: a side
drawer on desktop and a full-screen sheet on mobile.

#### Scenario: Desktop drawer
- **WHEN** the user opens the assistant on a desktop-width viewport
- **THEN** a side drawer appears over the current screen without navigating away

#### Scenario: Mobile sheet
- **WHEN** the user opens the assistant on a mobile-width viewport
- **THEN** a full-screen sheet appears above the bottom navigation

### Requirement: Server-side disable flag
The system SHALL provide a server-side flag that disables the assistant. When disabled, the
widget SHALL be hidden and chat requests SHALL be refused.

#### Scenario: Disabled assistant
- **WHEN** the assistant is disabled
- **THEN** the widget is not shown and any chat request is refused

### Requirement: Local clearable history
The system SHALL persist conversation history in the local database and SHALL let the user
clear it.

#### Scenario: Clear history
- **WHEN** the user clears the conversation history
- **THEN** the stored conversations are removed

### Requirement: Conversation switching
The system SHALL let the user list their stored conversations and switch the assistant to any
of them, keeping each conversation's history separate.

#### Scenario: Switch to a past conversation
- **WHEN** the user opens the conversation list and selects a past conversation
- **THEN** the assistant shows that conversation's history and continues it

#### Scenario: Conversations are named by their first message
- **WHEN** a conversation receives its first message
- **THEN** it is titled from that message rather than a generic placeholder

### Requirement: LLM errors are reported
When the selected LLM endpoint fails or is unreachable, the assistant SHALL report a clear
error rather than fail silently or hang.

#### Scenario: Endpoint unreachable
- **WHEN** the user sends a message and the selected LLM endpoint cannot be reached
- **THEN** the assistant reports a clear connection error
