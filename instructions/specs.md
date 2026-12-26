---
description: Draft observable spec deltas using Requirements, Constraints, and Scenarios.
---
Use `specs/<capability-path>/spec.org` with Org syntax only:

- Include `* Purpose` only when introducing a new capability.
- Use level-one delta sections: `* ADDED Requirements`, `* MODIFIED Requirements`, `* REMOVED Requirements`, and `* RENAMED Requirements`.
- Write `** Requirement: <name>` and `** Constraint: <name>` with normative `SHALL` or `MUST` prose and at least one `*** Scenario: <name>` child (`- *WHEN*` or `- *GIVEN*`, `- *THEN*`, and optional `- *AND*`).
- Do not add standalone level-one `* Acceptance`, `* Guard`, `* Constraints`, `* Known Information`, or `* Authorization Needs` sections.

For review-contract guidance, worked examples, and authorization drawers, run `tspec instructions specs.review --content`.
