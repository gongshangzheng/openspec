/**
 * Shared project-root guidance for skill template workflows.
 *
 * Keeps a concise preflight root check (`openspec list --json`) in every
 * workflow so agents distinguish uninitialized repositories, unreadable or
 * unregistered declared stores, auto-selected triggers, and explicit OpenSpec
 * requests without fabricating an implicit `openspec/` root.
 */
export const PROJECT_ROOT_GUARD = `**Project check:** Before any write (\`new change\`, \`archive\`, \`sync\`, or artifact edits), run \`openspec list --json\` (with \`--store <id>\` if a store is selected) and check \`root\` (a non-zero exit with \`"root": null\` is normal).
- If an error starts with \`Declared in\` or \`Invalid store declaration in\`, stop before writing and show its \`message\` and \`fix\`.
- **Auto-selected** (user did not name OpenSpec or this skill) with \`"root": null\`: drop OpenSpec and answer normally without mentioning OpenSpec setup.
- **Explicit OpenSpec request** (user named or invoked OpenSpec/this skill) with \`"root": null\`: stop before writing and ask whether to run \`openspec init\`, pass \`--store <id>\`, or continue without OpenSpec.
- Never run \`openspec init\` or create \`openspec/\` files as a side effect.`;
