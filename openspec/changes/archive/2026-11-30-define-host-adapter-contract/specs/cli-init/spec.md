## ADDED Requirements

### Requirement: Synchronize host adapters from resolved planning-home config during init

`openspec init` SHALL read `adapters` switches from the resolved planning home's `openspec/config.yaml` (honoring `store:` pointers), synchronize enabled registered adapters for selected tools, and remove OpenSpec-managed entries for disabled adapters without modifying pointer repo config files, CLI commands, or skills.

#### Scenario: Local repository init syncs enabled adapters and honors opt-out

- **WHEN** `openspec init` runs in a local repository where `openspec/config.yaml` disables one selected tool's adapter and leaves another enabled
- **THEN** init writes the enabled adapter's managed entry in the repository and removes or skips the disabled adapter's managed entry while still installing CLI skills normally

#### Scenario: Pointer repository init resolves switches from store config

- **WHEN** `openspec init` runs in a valid pointer repository whose store's `openspec/config.yaml` specifies `adapters` switches
- **THEN** init reads the switches from the store's config, applies them to the code repository's selected integrations, and leaves the pointer repository's `openspec/config.yaml` untouched
