import { promises as fs, type Dirent } from 'fs';
import path from 'path';

import {
  parseStateMachineModel,
  resolveFsmPath,
  type StateMachineNode,
  type StateMachineTransition,
} from '../core/model/index.js';
import { resolveRootForCommand } from '../core/root-selection.js';
import { FileSystemUtils } from '../utils/file-system.js';

export interface FsmListOptions {
  json?: boolean;
  store?: string;
  storePath?: string;
}

export interface FsmListItem {
  name: string;
  path: string;
}

export interface FsmShowOptions {
  state?: string;
  event?: string;
  json?: boolean;
  store?: string;
  storePath?: string;
}

export interface FsmShowState {
  id: string;
  label: string;
  description?: string;
  parentId?: string;
  isComposite?: boolean;
  line: number;
}

export interface FsmShowTransition {
  from: string;
  to: string;
  event?: string;
  guard?: string;
  effect?: string;
  note?: string;
  rawLabel?: string;
  line: number;
}

export interface FsmShowOutput {
  name: string;
  path: string;
  mode: 'full' | 'delta';
  direction?: string;
  filters?: {
    state?: string;
    event?: string;
  };
  states: FsmShowState[];
  transitions: FsmShowTransition[];
}

function toShowState(state: StateMachineNode): FsmShowState {
  return {
    id: state.id,
    label: state.label,
    ...(state.description !== undefined ? { description: state.description } : {}),
    ...(state.parentId !== undefined ? { parentId: state.parentId } : {}),
    ...(state.isComposite ? { isComposite: true } : {}),
    line: state.line,
  };
}

function toShowTransition(transition: StateMachineTransition): FsmShowTransition {
  return {
    from: transition.from,
    to: transition.to,
    ...(transition.event !== undefined ? { event: transition.event } : {}),
    ...(transition.guard !== undefined ? { guard: transition.guard } : {}),
    ...(transition.effect !== undefined ? { effect: transition.effect } : {}),
    ...(transition.note !== undefined ? { note: transition.note } : {}),
    ...(transition.rawLabel !== undefined ? { rawLabel: transition.rawLabel } : {}),
    line: transition.line,
  };
}

function formatTransitionLabel(transition: FsmShowTransition): string {
  const head = [
    transition.event,
    transition.guard !== undefined ? `[${transition.guard}]` : undefined,
  ]
    .filter(Boolean)
    .join(' ');
  const effect = transition.effect !== undefined ? `/ ${transition.effect}` : '';
  const body = [head, effect].filter(Boolean).join(' ');
  const note = transition.note !== undefined ? `# ${transition.note}` : '';
  return [body, note].filter(Boolean).join(' ');
}

function normalizeFilterOption(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${flag} must not be empty.`);
  }
  return trimmed;
}

export async function fsmListCommand(options: FsmListOptions = {}): Promise<void> {
  const root = await resolveRootForCommand(
    { store: options.store, storePath: options.storePath },
    {
      json: options.json,
      failurePayload: { fsms: [], root: null },
    }
  );
  if (!root) {
    return;
  }

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = path.resolve(path.join(planningRoot, 'fsms'));
  const items: FsmListItem[] = [];

  let entries: Dirent[];
  try {
    entries = await fs.readdir(fsmsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    entries = [];
  }

  for (const entry of entries) {
    if (!entry.name.toLowerCase().endsWith('.mmd')) {
      continue;
    }
    const fullPath = path.join(fsmsDir, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        if (!(await fs.stat(fullPath)).isFile()) {
          continue;
        }
        FileSystemUtils.assertPathWithin(fsmsDir, fullPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        throw error;
      }
    } else if (!entry.isFile()) {
      continue;
    }

    items.push({
      name: entry.name.slice(0, -4),
      path: FileSystemUtils.toPosixPath(path.relative(planningRoot, fullPath)),
    });
  }

  items.sort((a, b) => a.name.localeCompare(b.name));

  if (options.json) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }

  if (items.length === 0) {
    console.log('No FSMs found');
    return;
  }

  for (const item of items) {
    console.log(`${item.name}: ${item.path}`);
  }
}

export async function fsmShowCommand(name: string, options: FsmShowOptions = {}): Promise<void> {
  const stateFilter = normalizeFilterOption(options.state, '--state');
  const eventFilter = normalizeFilterOption(options.event, '--event');

  const root = await resolveRootForCommand(
    { store: options.store, storePath: options.storePath },
    {
      json: options.json,
    }
  );
  if (!root) {
    return;
  }

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = path.join(planningRoot, 'fsms');
  const fsmPath = resolveFsmPath(fsmsDir, name);
  const relativePath = FileSystemUtils.toPosixPath(path.relative(planningRoot, fsmPath));

  let content: string;
  try {
    content = await fs.readFile(fsmPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`FSM '${name}' not found at ${relativePath}`);
    }
    throw error;
  }

  const parsed = parseStateMachineModel(content, { filePath: fsmPath });
  const errors = parsed.issues.filter((issue) => issue.level === 'ERROR');
  if (errors.length > 0) {
    const details = errors.map((issue) => `line ${issue.line ?? '?'}: ${issue.message}`).join('; ');
    throw new Error(`Failed to parse FSM '${name}' at ${relativePath}: ${details}`);
  }

  const filteredTransitions = parsed.model.transitions.filter((transition) => {
    if (stateFilter && transition.from !== stateFilter && transition.to !== stateFilter) {
      return false;
    }
    if (eventFilter && transition.event !== eventFilter) {
      return false;
    }
    return true;
  });

  const filteredStates =
    !stateFilter && !eventFilter
      ? parsed.model.states
      : eventFilter
        ? parsed.model.states.filter((state) =>
            filteredTransitions.some(
              (transition) => transition.from === state.id || transition.to === state.id
            )
          )
        : parsed.model.states.filter((state) => state.id === stateFilter);

  const output: FsmShowOutput = {
    name,
    path: relativePath,
    mode: parsed.model.metadata.mode,
    ...(parsed.model.direction !== undefined ? { direction: parsed.model.direction } : {}),
    ...(stateFilter || eventFilter
      ? {
          filters: {
            ...(stateFilter ? { state: stateFilter } : {}),
            ...(eventFilter ? { event: eventFilter } : {}),
          },
        }
      : {}),
    states: filteredStates.map(toShowState),
    transitions: filteredTransitions.map(toShowTransition),
  };

  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`FSM: ${output.name} (${output.path})`);
  if (output.direction) {
    console.log(`Direction: ${output.direction}`);
  }
  if (output.filters) {
    const filterParts = [
      output.filters.state ? `state=${output.filters.state}` : undefined,
      output.filters.event ? `event=${output.filters.event}` : undefined,
    ].filter(Boolean);
    console.log(`Filters: ${filterParts.join(', ')}`);
  }

  console.log(`States (${output.states.length}):`);
  if (output.states.length === 0) {
    console.log('  (none)');
  } else {
    for (const state of output.states) {
      const labelSuffix = state.label !== state.id ? `: ${state.label}` : '';
      console.log(`  ${state.id}${labelSuffix}`);
    }
  }

  console.log(`Transitions (${output.transitions.length}):`);
  if (output.transitions.length === 0) {
    console.log('  (none)');
  } else {
    for (const transition of output.transitions) {
      const label = formatTransitionLabel(transition);
      console.log(`  ${transition.from} --> ${transition.to}${label ? ` : ${label}` : ''}`);
    }
  }
}
