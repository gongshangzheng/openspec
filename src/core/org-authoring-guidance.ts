/**
 * Model-visible Org authoring guidance shared by CLI instructions, generated
 * workflow skills, the Pi harness, and task-start reminders.
 */

export const ORG_SYNTAX_HINT =
  'MUST use Org syntax (never write Markdown syntax): * Section, ~code~ (main specs =code=), #+BEGIN_SRC <lang> ... #+END_SRC, $HOME/... .';

export const FSM_CREATION_RULE =
  'Author the optional FSM (`fsms/<slug>.mmd`) with `%% tspec-fsm: mode=<full|delta> slug=<file-name> lifecycle=<terminating|persistent>` only when the change involves multi-state transitions, waiting/retry/cancel/reject lifecycles, guard conditions, or concurrent branches; skip it for pure config, copy, styling, or single-step CRUD.';

export const ORG_SKILL_GUIDANCE = [
  '**Org syntax for `.org` change documents (mandatory)**',
  '- All `.org` change documents (`proposal.org`, `design.org`, `tasks.org`, `specs/**/*.org`) MUST use Org syntax (Org headings, property drawers, lists, inline code, source blocks, tables); never use Markdown syntax.',
  '- Honor the `syntaxHint` returned by `tspec instructions <artifact-id> --change "<name>" --json`, follow its `template`, and keep `tasks.org` in the `workflow-v1` Org model.',
  `- ${FSM_CREATION_RULE}`,
].join('\n');

export const LIVING_CHANGE_HINT =
  'Change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, and tasks as needed (including inserting or splitting tasks), following Org syntax and existing CLI steps.';

export const LIVING_CHANGE_GUIDANCE = `**Living change:** ${LIVING_CHANGE_HINT}`;

export const HUMAN_REVIEW_GUIDANCE = [
  '**Human review (`spec-driven-org`)**',
  '- Opt in with `review_contract: true` in `.openspec.yaml`; then Proposal fills `Intent`, `Scope`, `Permissions Requested`, `Acceptance`, and `requirement_refs` cites confirmed `tspec/requirements/requirements.org` IDs and versions. Design uses `Approach`; Spec uses `** Constraint:` plus review drawer properties. Ordinary Changes keep these optional. Read one rule, template, or context value with `tspec instructions <artifact-id> --change "<name>" --detail <key> --json`.',
  '- Approved Spec scenarios and effective deltas govern execution; Proposal is background and confirmation is version-bound. Facts, checks, and `decisions.yaml` records never grant permission (`torcho-core` or a trusted channel checks it). Clarify before Change; one requirement may yield many Changes, without personal questionnaires (`MyConf` boundary).',
].join('\n');

export const TASK_START_RECOMMENDATION =
  'Start tasks with tspec task next --start --change "<name>" --json.';

export const ORG_TASK_EDIT_GUIDANCE =
  'Edit tasks.org in Org syntax only (no Markdown).';
