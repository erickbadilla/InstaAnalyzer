# Spec Delta

## ADDED Requirements

### Requirement: Default placeholder avatars are not captured at scan

A scan that reads list rows SHALL NOT capture Instagram's default placeholder avatar — it is not a
profile picture. A tracked member whose only avatar is the default SHALL have no cached picture in
the shared username-keyed avatar cache, and is reported as absent (the same "avatar absent"
outcome as a failed download). Detection is by image content, as in collect.

#### Scenario: Default placeholder not captured at scan

- **WHEN** a scan reads a row whose avatar is Instagram's default placeholder
- **THEN** no avatar file is written for that member and the member is reported with the avatar
  absent

#### Scenario: Real picture still captured at scan

- **WHEN** a scan reads a row whose avatar is a real profile picture
- **THEN** the picture is downloaded into the local avatar cache as before