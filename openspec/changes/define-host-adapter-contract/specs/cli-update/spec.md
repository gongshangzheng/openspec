## ADDED Requirements

### Requirement: Synchronize host adapters and plan dry-run changes during update

`openspec update` SHALL read `adapters` switches from the resolved planning home's `openspec/config.yaml`, refresh enabled registered adapters for configured tools, remove OpenSpec-managed entries when disabled or deselected, and include those planned operations in `openspec update --dry-run` without writing to disk.

#### Scenario: Update refreshes enabled adapters and removes disabled managed entries

- **WHEN** `openspec update` runs in a project where an adapter's config switch was changed to `false` or its tool is no longer configured
- **THEN** update removes only that adapter's OpenSpec-managed entry files and keeps all skills, user-owned files, and unrelated config intact

#### Scenario: Update dry-run plans adapter writes and removals without disk mutation

- **WHEN** `openspec update --dry-run` runs with registered host adapters enabled or disabled
- **THEN** the returned update plan records the expected adapter create, update, or remove file operations
- **AND** no files on disk are modified
