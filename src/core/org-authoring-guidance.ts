/**
 * Model-visible Org authoring guidance shared by CLI instructions, generated
 * workflow skills, the Pi harness, and task-start reminders.
 */

export const ORG_SYNTAX_HINT =
  'MUST use Org syntax (never write Markdown syntax): * Section, ~code~ (main specs =code=), #+BEGIN_SRC <lang> ... #+END_SRC, $HOME/... .';

export const FSM_CREATION_RULE =
  'Author the optional FSM (`fsms/<name>.mmd`) only when the change involves multi-state transitions, waiting/retry/cancel/reject lifecycles, guard conditions, or concurrent branches; skip it for pure config, copy, styling, or single-step CRUD.';

export const ORG_SKILL_GUIDANCE = [
  '**Org syntax for `.org` change documents (mandatory)**',
  '- All `.org` change documents (`proposal.org`, `design.org`, `tasks.org`, `specs/**/*.org`) MUST use Org syntax (Org headings, property drawers, lists, inline code, source blocks, tables); never use Markdown syntax.',
  '- Honor the `syntaxHint` returned by `tspec instructions <artifact-id> --change "<name>" --json`, follow its `template`, and keep `tasks.org` in the `leaf-v1` Org model.',
  `- ${FSM_CREATION_RULE}`,
].join('\n');

export const LIVING_CHANGE_HINT =
  'Change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, and tasks as needed (including inserting or splitting tasks), following Org syntax and existing CLI steps.';

export const LIVING_CHANGE_GUIDANCE = `**Living change:** ${LIVING_CHANGE_HINT}`;

export const TASK_START_RECOMMENDATION =
  'Start tasks with tspec task next --start --change "<name>" --json.';

export const ORG_TASK_EDIT_GUIDANCE =
  'Edit tasks.org in Org syntax only (no Markdown).';
