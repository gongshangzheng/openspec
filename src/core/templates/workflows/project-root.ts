/**
 * Shared project-root guidance for skill template workflows.
 *
 * Keeps a concise preflight root check (`tspec change list --json`) in every
 * workflow so agents distinguish uninitialized repositories, unreadable or
 * unregistered declared stores, auto-selected triggers, and explicit tspec
 * requests without fabricating an implicit `tspec/` root.
 */
export const PROJECT_ROOT_GUARD = `**Project check:** Before any write (\`change new\`, \`archive\`, \`sync\`, or artifact edits), run \`tspec change list --json\` (with \`--store <id>\` if a store is selected) and check \`root\` (a non-zero exit with \`"root": null\` is normal).
- If an error starts with \`Declared in\` or \`Invalid store declaration in\`, stop before writing and show its \`message\` and \`fix\`.
- **Auto-selected** (user did not name tspec or this skill) with \`"root": null\`: drop tspec and answer normally without mentioning tspec setup.
- **Explicit tspec request** (user named or invoked tspec/this skill) with \`"root": null\`: stop before writing and ask whether to run \`tspec init\`, pass \`--store <id>\`, or continue without tspec.
- Never run \`tspec init\` or create \`tspec/\` files as a side effect. When a repository overrides the planning root (for example \`.torcho/tspec/\` via \`TSPEC_DIR\`), \`tspec\` does not modify \`.gitignore\` automatically; if \`.torcho/\` is ignored and you want to track planning docs, add \`!.torcho/tspec/\` manually.`;
