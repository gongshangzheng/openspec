/**
 * Model-visible Org authoring guidance shared by CLI instructions, generated
 * workflow skills, the Pi harness, and task-start reminders.
 */

export const ORG_SYNTAX_HINT = [
  'Org syntax card (this artifact is an .org file):',
  'All change .org documents MUST use Org syntax (Org headings with asterisks, :PROPERTIES: drawers, - lists, ~code~ inline spans, #+BEGIN_SRC blocks, and | tables); never write Markdown syntax (# headings, backtick fences, or - [ ] checkboxes).',
  '- Headings use asterisks: * Section, ** Subsection.',
  '- Inline code in change documents uses ~code~; main specs use =code=. Close each span with the marker that opened it; backticks render literally.',
  '- Source blocks: #+BEGIN_SRC <lang> ... #+END_SRC.',
  '- No comparison expressions inside an inline span - write that as prose.',
  '- Write home directories as $HOME/... .',
].join('\n');

export const ORG_SKILL_GUIDANCE = [
  '**Org syntax for `.org` change documents (mandatory)**',
  '- All `.org` change documents (`proposal.org`, `design.org`, `tasks.org`, `specs/**/*.org`) MUST use Org syntax (Org headings, property drawers, lists, inline code, source blocks, tables); never use Markdown syntax.',
  '- Honor the `syntaxHint` returned by `openspec instructions <artifact-id> --change "<name>" --json`, follow its `template`, and keep `tasks.org` in the `leaf-v1` Org model.',
].join('\n');

export const LIVING_CHANGE_HINT =
  'Change documents and tasks are living: when new facts, constraints, errors, or missed tasks appear, check and update proposal, design, specs, and tasks as needed (including inserting or splitting tasks), following Org syntax and existing CLI steps.';

export const LIVING_CHANGE_GUIDANCE = `**Living change:** ${LIVING_CHANGE_HINT}`;

export const TASK_START_RECOMMENDATION =
  'Use openspec task next --start --change "<name>" --json to start tasks and receive the role contract and start guidance.';

export const ORG_TASK_EDIT_GUIDANCE =
  'When you edit tasks.org, use Org syntax only; never write Markdown syntax.';
