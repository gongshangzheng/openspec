/**
 * Shared store-selection guidance for skill template workflows.
 *
 * Interpolated into every workflow's instructions so generated skills
 * concisely teach how to target a registered store with `--store <id>`.
 */
export const STORE_SELECTION_GUIDANCE = `**Store selection:** If targeting a registered store, run \`openspec store list --json\`, then pass \`--store <id>\` on all store-scoped CLI commands (treat \`--store <id>\` as sticky for the rest of the workflow). Every unscoped example of those commands below is shorthand: before running it, append the flag. Without a store, commands act on the nearest \`openspec/\` root.`;
