import { promises as fs, type Dirent } from 'fs';
import path from 'path';

import {
  checkStateMachineModel,
  resolveFsmPath,
  parseStateMachineModel,
  type FsmLifecycle,
  type StateMachineNode,
  type StateMachineTransition,
} from '../core/model/index.js';
import { resolveRootForCommand, type ResolvedOpenSpecRoot } from '../core/root-selection.js';
import { validateChangeName } from '../utils/change-utils.js';
import { FileSystemUtils } from '../utils/file-system.js';

export interface FsmListOptions {
  change?: string;
  json?: boolean;
  store?: string;
}

export interface FsmListItem {
  slug: string;
  lifecycle: FsmLifecycle;
  path: string;
}

export interface FsmShowOptions extends FsmListOptions {
  state?: string;
  event?: string;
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
  slug: string;
  path: string;
  mode: 'full' | 'delta';
  lifecycle: FsmLifecycle;
  direction?: string;
  filters?: {
    state?: string;
    event?: string;
  };
  stateCount: number;
  transitionCount: number;
  states: FsmShowState[];
  transitions?: FsmShowTransition[];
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

async function resolveFsmDirectory(root: ResolvedOpenSpecRoot, change?: string): Promise<string> {
  if (change === undefined) return path.join(path.dirname(root.specsDir), 'fsms');
  const validation = validateChangeName(change);
  if (!validation.valid || change === 'archive') {
    throw new Error(validation.error ?? `Invalid change '${change}'`);
  }
  const changeDir = path.join(root.changesDir, change);
  FileSystemUtils.assertPathWithin(root.changesDir, changeDir);
  try {
    if (!(await fs.stat(changeDir)).isDirectory()) throw new Error(`Invalid change '${change}'`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Change '${change}' not found`);
    }
    throw error;
  }
  return FileSystemUtils.resolveProjectArtifactPath(changeDir, 'fsms');
}

export async function fsmListCommand(options: FsmListOptions = {}): Promise<void> {
  const root = await resolveRootForCommand(
    { store: options.store },
    {
      json: options.json,
      failurePayload: { fsms: [], root: null },
    }
  );
  if (!root) {
    return;
  }

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = await resolveFsmDirectory(root, options.change);
  const items: FsmListItem[] = [];
  const invalidItems: string[] = [];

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

    const content = await fs.readFile(fullPath, 'utf-8');
    const parsed = parseStateMachineModel(content, { filePath: fullPath });
    const errors = parsed.issues.filter((issue) => issue.level === 'ERROR');
    if (errors.length > 0) {
      const relativePath = FileSystemUtils.toPosixPath(path.relative(planningRoot, fullPath));
      invalidItems.push(
        ...errors.map((issue) => `${relativePath}:${issue.line ?? '?'}: ${issue.message}`)
      );
      continue;
    }

    items.push({
      slug: parsed.model.metadata.slug,
      lifecycle: parsed.model.metadata.lifecycle,
      path: FileSystemUtils.toPosixPath(path.relative(planningRoot, fullPath)),
    });
  }

  if (invalidItems.length > 0) {
    throw new Error(`Invalid FSM files:\n  - ${invalidItems.join('\n  - ')}`);
  }

  items.sort((a, b) => a.slug.localeCompare(b.slug));

  if (options.json) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }

  if (items.length === 0) {
    console.log('No FSMs found');
    return;
  }

  for (const item of items) {
    console.log(`${item.slug}: ${item.path} (${item.lifecycle})`);
  }
}

export async function fsmShowCommand(name: string, options: FsmShowOptions = {}): Promise<void> {
  const stateFilter = normalizeFilterOption(options.state, '--state');
  const eventFilter = normalizeFilterOption(options.event, '--event');

  const root = await resolveRootForCommand(
    { store: options.store },
    {
      json: options.json,
    }
  );
  if (!root) {
    return;
  }

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = await resolveFsmDirectory(root, options.change);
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

  const validation = checkStateMachineModel(content, { filePath: fsmPath });
  const errors = validation.issues.filter((issue) => issue.level === 'ERROR');
  if (errors.length > 0) {
    const details = errors.map((issue) => `line ${issue.line ?? '?'}: ${issue.message}`).join('; ');
    throw new Error(`Failed to validate FSM '${name}' at ${relativePath}: ${details}`);
  }
  const parsed = { model: validation.model };

  const stateIds = new Set(parsed.model.states.map((state) => state.id));
  const eventNames = new Set(
    parsed.model.transitions
      .map((transition) => transition.event)
      .filter((event): event is string => event !== undefined)
  );
  if (stateFilter !== undefined && !stateIds.has(stateFilter)) {
    const availableStates = stateIds.size > 0 ? [...stateIds].join(', ') : '(none)';
    throw new Error(`Unknown state '${stateFilter}'. Available states: ${availableStates}`);
  }
  if (eventFilter !== undefined && !eventNames.has(eventFilter)) {
    const availableEvents = eventNames.size > 0 ? [...eventNames].join(', ') : '(none)';
    throw new Error(`Unknown event '${eventFilter}'. Available events: ${availableEvents}`);
  }

  const filtersActive = Boolean(stateFilter || eventFilter);
  const filteredTransitions = parsed.model.transitions.filter((transition) => {
    if (stateFilter && transition.from !== stateFilter && transition.to !== stateFilter) {
      return false;
    }
    if (eventFilter && transition.event !== eventFilter) {
      return false;
    }
    return true;
  });

  const filteredStates = !filtersActive
    ? parsed.model.states
    : eventFilter
      ? parsed.model.states.filter((state) =>
          filteredTransitions.some(
            (transition) => transition.from === state.id || transition.to === state.id
          )
        )
      : parsed.model.states.filter((state) => state.id === stateFilter);

  const includeTransitions = filtersActive;
  const output: FsmShowOutput = {
    slug: parsed.model.metadata.slug,
    path: relativePath,
    mode: parsed.model.metadata.mode,
    lifecycle: parsed.model.metadata.lifecycle,
    ...(parsed.model.direction !== undefined ? { direction: parsed.model.direction } : {}),
    ...(filtersActive
      ? {
          filters: {
            ...(stateFilter ? { state: stateFilter } : {}),
            ...(eventFilter ? { event: eventFilter } : {}),
          },
        }
      : {}),
    stateCount: filteredStates.length,
    transitionCount: filteredTransitions.length,
    states: filteredStates.map(toShowState),
    ...(includeTransitions
      ? { transitions: filteredTransitions.map(toShowTransition) }
      : {}),
  };

  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`FSM: ${output.slug} (${output.path}, ${output.lifecycle})`);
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

  console.log(`States (${output.stateCount}):`);
  if (output.states.length === 0) {
    console.log('  (none)');
  } else {
    for (const state of output.states) {
      const labelSuffix = state.label !== state.id ? `: ${state.label}` : '';
      console.log(`  ${state.id}${labelSuffix}`);
    }
  }

  if (!includeTransitions) {
    console.log(`Transitions: ${output.transitionCount}`);
    return;
  }

  console.log(`Transitions (${output.transitionCount}):`);
  if (!output.transitions || output.transitions.length === 0) {
    console.log('  (none)');
  } else {
    for (const transition of output.transitions) {
      const label = formatTransitionLabel(transition);
      console.log(`  ${transition.from} --> ${transition.to}${label ? ` : ${label}` : ''}`);
    }
  }
}
