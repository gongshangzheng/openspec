## ADDED Requirements

### Requirement: Load project-level host adapter switches independently

The system SHALL parse the optional `adapters` section in `openspec/config.yaml` (`pi.enabled`, `mcp.enabled`, `mcp.hosts.<host>`, and `emacs.enabled`) independently from other config fields, default omitted switches to enabled (`true`), warn on invalid entries without discarding valid config, and report inert `adapters` declarations in pointer repositories through `openspec doctor`.

#### Scenario: Valid adapters switches load cleanly

- **WHEN** `openspec/config.yaml` defines valid boolean values under `adapters.pi.enabled`, `adapters.mcp.enabled`, `adapters.mcp.hosts`, or `adapters.emacs.enabled`
- **THEN** `readProjectConfig` returns the parsed `adapters` switches alongside other valid fields

#### Scenario: Omitted switches default to enabled

- **WHEN** `adapters` or any individual adapter switch is omitted from `openspec/config.yaml`
- **THEN** `resolveHostAdapterSwitch` evaluates the adapter and host switches as enabled (`true`)

#### Scenario: Invalid adapters field warns without discarding other valid config

- **WHEN** `openspec/config.yaml` contains a malformed `adapters` value alongside a valid `schema`
- **THEN** `readProjectConfig` logs a warning and still returns the valid `schema`

#### Scenario: Pointer repository adapters declaration warns in doctor

- **WHEN** a config-only pointer repository declares `adapters` in its own `openspec/config.yaml` instead of the resolved store's config
- **THEN** `openspec doctor` includes `adapters` in the `pointer_declarations_inert` warning
