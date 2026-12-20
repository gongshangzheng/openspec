/**
 * Static template strings for Zsh completion scripts.
 * These are Zsh-specific helper functions that never change.
 */

export const ZSH_DYNAMIC_HELPERS = `# Dynamic completion helpers

# Use tspec __complete to get available changes
_tspec_complete_changes() {
  local -a changes
  while IFS=$'\\t' read -r id desc; do
    changes+=("$id:$desc")
  done < <(tspec __complete changes 2>/dev/null)
  _describe "change" changes
}

# Use tspec __complete to get available specs
_tspec_complete_specs() {
  local -a specs
  while IFS=$'\\t' read -r id desc; do
    specs+=("$id:$desc")
  done < <(tspec __complete specs 2>/dev/null)
  _describe "spec" specs
}

# Get both changes and specs
_tspec_complete_items() {
  local -a items
  while IFS=$'\\t' read -r id desc; do
    items+=("$id:$desc")
  done < <(tspec __complete changes 2>/dev/null)
  while IFS=$'\\t' read -r id desc; do
    items+=("$id:$desc")
  done < <(tspec __complete specs 2>/dev/null)
  _describe "item" items
}

# Use tspec __complete to get available schemas
_tspec_complete_schemas() {
  local -a schemas
  while IFS=$'\\t' read -r id desc; do
    schemas+=("$id:$desc")
  done < <(tspec __complete schemas 2>/dev/null)
  _describe "schema" schemas
}`;
