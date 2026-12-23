# Spec Delta

## MODIFIED Requirements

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