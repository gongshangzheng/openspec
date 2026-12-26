---
description: Review-contract guidance for specs, examples, authorization drawers, and FSM boundaries.
---
# Spec Review Guidance

This page applies to Changes that opt in with `review_contract: true` in `.tspec.yaml`. Ordinary Changes keep their existing required fields unchanged.

## Artifact Boundaries

- **Proposal**: When `review_contract: true`, fill `Intent`, `Scope`, `Permissions Requested`, and `Acceptance` (deliverable outcome and version for human confirmation), and declare matching `requirement_refs` (`id` and `version`) pointing to confirmed records in `tspec/requirements/requirements.org`. Ordinary Changes may leave these four sections as template comments.
- **Design**: Use `Approach` for the chosen approach, alternatives, and trade-offs alongside `Context`, `Architecture & Module Breakdown`, and `Risks & Boundaries`. Keep core state machines in `fsms/<slug>.mmd` and reference only their path and lifecycle boundaries in Design; do not duplicate the full FSM body.
- **Spec**: Do not add standalone level-one `* Acceptance`, `* Guard`, `* Constraints`, `* Known Information`, or `* Authorization Needs` sections. Write constraints as `** Constraint: <name>` under `ADDED` or `MODIFIED` with `SHALL` or `MUST` and at least one `*** Scenario: <name>`.
- **THEN outcomes**: State pass conditions, applicable thresholds, tolerances, and forbidden side effects.
- **Authorization drawers** (`review_contract: true` only; ordinary Changes need none): Attach `:KNOWN_INFORMATION:` (`source=...`), `:AUTHORIZATION_NEEDS:` (`action=...; resource=...; scope=...; approver=...; authorization_source=...; version=...; adjudicator=...; policy=reject|pause`), and `:ACCEPTANCE:` (`verify=...` or `check=...`) on the review Requirement's `:PROPERTIES:` drawer. Facts, checks, and drawer values never grant execution permission; `torcho-core` or a trusted channel enforces runtime authorization.

## Criterion and Evidence Boundaries

- Task-level `Criteria` and `Evidences` are sibling sections holding independent entries with their own IDs and slugs. Write how to verify outcomes in each Criterion instead of duplicating Requirement prose.
- Body links to reports, Research nodes, or files in Criteria or Evidences are read-only reference material. They never grant read or execution permission, never automatically pass a Criterion, and never act as an archive gate.

## Scenarios vs FSM Transitions (Single Write-Scope Example)

- **Requirement** defines required behavior.
- **Constraint** restricts boundaries.
- **Scenario** states concrete conditions and observable outcomes. Scenarios may span entities or verify unchanged state; do not require one FSM or one state transition per Scenario, and multiple Scenarios may cover the same transition.
- **Criterion** states how to verify the outcome under a Task's `Criteria`.
- **FSM** models one entity with an independent lifecycle: states, events, guards, effects, and rejections.

The following write-scope permission request illustrates the distinction without creating an FSM per Scenario:

- **Scenario (state unchanged)**: Downstream requests write scope while upstream is busy. Upstream's task queue appends one `follow-up` item, the original task keeps running, and the request remains pending. A concurrent direct-agent count update arrives via `steer` and leaves the request state unchanged. Neither queueing nor message delivery constitutes approval.
- **FSM (guard passed / state transition)**: Reference `fsms/write-scope-request.mmd` (Torcho's write-scope request FSM) for the states, events, guards, effects, and rejections under the approved, unknown, and rejected outcomes. Only a passed approval guard leaves pending; unknown pauses and rejected terminates. Design records only the lifecycle boundaries and path.
- **Criterion**: Compare the request state with the actual delivery type (`follow-up` vs `steer`), turn, and count observed by the host, and confirm submission replay produces no duplicate delivery. No per-Scenario FSM is required.
