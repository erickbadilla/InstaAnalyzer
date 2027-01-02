# Spec Delta

## ADDED Requirements

### Requirement: Default placeholder avatars are not cached

Instagram's default placeholder avatar — the gray silhouette for accounts with no profile picture —
is not a profile picture. The avatar cache SHALL NOT store it: such an account SHALL end up with no
cached picture and no stored picture reference, so `hasProfilePic` reports it as absent. Detection
is by image content, not URL or DOM.

#### Scenario: Default placeholder not cached

- **WHEN** a collect reads a row whose avatar is Instagram's default placeholder
- **THEN** no avatar file is written for that account and it has no stored picture reference

#### Scenario: Real picture still cached

- **WHEN** a collect reads a row whose avatar is a real profile picture
- **THEN** the picture is downloaded into the local avatar cache as before

#### Scenario: Already-cached placeholders are cleared

- **WHEN** the default-placeholder detection runs against the existing avatar cache
- **THEN** previously-cached placeholder pictures are removed and their picture references cleared,
  without requiring a re-collect