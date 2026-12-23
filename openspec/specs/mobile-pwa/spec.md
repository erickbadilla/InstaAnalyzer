# mobile-pwa Specification

## Purpose

Makes the dashboard an installable mobile web app with push notifications for operation
lifecycle events, so the user can be notified away from the host machine without the app
polling or the phone maintaining a persistent connection.

## Requirements

### Requirement: Installable PWA

The dashboard SHALL be installable as a progressive web app (web app manifest + service
worker) to the home screen on Android and iOS, presenting the app's brand mark as the
home screen icon.

#### Scenario: Installable over the tailnet endpoint

- **WHEN** the user opens the dashboard over the tailnet HTTPS endpoint in a supporting
  browser
- **THEN** the app can be installed to the device home screen

#### Scenario: Home screen icon is the brand mark

- **WHEN** the app is installed to the device home screen on Android or iOS
- **THEN** the home screen icon is the app's brand mark — not a page screenshot (iOS) or
  a default/blank icon

### Requirement: Mobile navigation

The dashboard SHALL be navigable on a phone-sized viewport: a navigation control SHALL be
visible and every primary destination SHALL be reachable from any screen (not only one-way
from dashboard tiles), and wide content (tables, lists, tab rows) SHALL scroll within its own
container rather than overflowing the viewport.

#### Scenario: Navigating between modules on a phone

- **WHEN** the dashboard is opened on a phone-sized viewport
- **THEN** a navigation control is visible and every primary destination is reachable from
  any screen

#### Scenario: Wide content does not overflow

- **WHEN** a table, list, or tab row is wider than the viewport
- **THEN** it scrolls within its own container and the page does not scroll horizontally

### Requirement: Push subscription management

The app SHALL manage Web Push subscriptions for paired devices, storing the subscription
endpoints needed to deliver notifications to each device.

#### Scenario: Subscribe a device

- **WHEN** a paired device grants notification permission
- **THEN** the app stores that device's push subscription for later notification

### Requirement: Lifecycle push notifications

The app SHALL send push notifications for operation lifecycle events — operation completed
and challenge detected (resume needed) — to subscribed devices.

#### Scenario: Operation completes

- **WHEN** a supervised operation reaches a terminal state
- **THEN** subscribed devices receive a completion notification

#### Scenario: Challenge detected

- **WHEN** a run hard-stops on a challenge or restriction
- **THEN** subscribed devices receive a "resume needed" notification

### Requirement: Minimal notification payloads

Push notification payloads SHALL carry only the event class and aggregate counts, and
SHALL NOT include DM text, usernames, or other sensitive content.

#### Scenario: Payload content

- **WHEN** a notification is sent
- **THEN** its body names the event and counts only, with no sensitive content

### Requirement: Progress stays on the local channel

Operation progress SHALL remain delivered over the existing WebSocket/SSE channel. Push
notifications are a notification channel only and SHALL NOT replace or carry progress
updates.

#### Scenario: Progress channel unchanged

- **WHEN** an operation runs
- **THEN** progress updates flow over WebSocket/SSE, not push
