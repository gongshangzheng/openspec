import type { IconCategory, IconMap, IconOverrides } from '../index.js';

export const fallbackIcon = '\u2022';

export const defaultIconMap: IconMap = {
  taskStatus: {
    todo: '\u25cb',
    doing: '\u25d0',
    blocked: '!',
    waiting: '\u2026',
    done: '\u25cf',
    cancelled: '\u00d7',
    aborted: '\u2298'
  },
  nodeStatus: {
    idle: '\u25cb',
    queued: '\u25cb',
    running: '\u25d0',
    succeeded: '\u25cf',
    failed: '!',
    skipped: '\u2013'
  },
  agentStatus: {
    idle: '\u25cb',
    busy: '\u25d0',
    waiting: '\u2026',
    error: '!',
    offline: '\u2298'
  },
  waitKind: {
    approval: '?',
    dependency: '\u2192',
    input: '\u270e',
    resource: '\u25f4',
    review: '\u25c7'
  },
  role: {
    planner: '\u25c7',
    worker: '\u25c6',
    reviewer: '\u25c8',
    coordinator: '\u25ce'
  },
  groupMode: {
    status: '\u25c9',
    wave: '\u2261',
    lane: '\u2263',
    kind: '\u25a7'
  },
  view: {
    tree: '\u2514',
    dependencies: '\u21c4',
    waves: '\u2261',
    lanes: '\u2263',
    execution: '\u25b6',
    evolution: '\u21ba',
    fsm: '\u25c7',
    spec: '\u25a4'
  },
  modeLabel: {
    dark: '\u25d1',
    light: '\u25cb',
    system: '\u25d0'
  },
  action: {
    expand: '+',
    collapse: '\u2212',
    zoomIn: '\u2295',
    zoomOut: '\u2296',
    fitView: '\u26f6',
    reset: '\u21ba',
    refresh: '\u21bb',
    inspect: '\u25c7',
    help: '?',
    settings: '\u2699',
    close: '\u00d7',
    retry: '\u21ba'
  }
};

export const defaultIconLabels: Readonly<Record<IconCategory, Readonly<Record<string, string>>>> = {
  taskStatus: {
    todo: 'Not started',
    doing: 'In progress',
    blocked: 'Blocked',
    waiting: 'Waiting',
    done: 'Done',
    cancelled: 'Cancelled',
    aborted: 'Aborted'
  },
  nodeStatus: {
    idle: 'Idle',
    queued: 'Queued',
    running: 'Running',
    succeeded: 'Succeeded',
    failed: 'Failed',
    skipped: 'Skipped'
  },
  agentStatus: {
    idle: 'Idle',
    busy: 'Busy',
    waiting: 'Waiting',
    error: 'Error',
    offline: 'Offline'
  },
  waitKind: {
    approval: 'Approval required',
    dependency: 'Dependency pending',
    input: 'Input required',
    resource: 'Resource busy',
    review: 'Review pending'
  },
  role: {
    planner: 'Planner',
    worker: 'Worker',
    reviewer: 'Reviewer',
    coordinator: 'Coordinator'
  },
  groupMode: {
    status: 'Group by status',
    wave: 'Group by wave',
    lane: 'Group by lane',
    kind: 'Group by kind'
  },
  view: {
    tree: 'Task tree',
    dependencies: 'Dependencies',
    waves: 'Waves',
    lanes: 'Lanes',
    execution: 'Execution',
    evolution: 'Evolution',
    fsm: 'State machine',
    spec: 'Specification'
  },
  modeLabel: {
    dark: 'Dark',
    light: 'Light',
    system: 'Follow system'
  },
  action: {
    expand: 'Expand',
    collapse: 'Collapse',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    fitView: 'Fit view',
    reset: 'Reset',
    refresh: 'Refresh',
    inspect: 'Inspect',
    help: 'Help',
    settings: 'Settings',
    close: 'Close',
    retry: 'Retry'
  }
};

export function resolveIconMap(overrides: IconOverrides = {}): IconMap {
  const resolved: Record<IconCategory, Readonly<Record<string, string>>> = { ...defaultIconMap };
  for (const category of Object.keys(defaultIconMap) as IconCategory[]) {
    const override = overrides[category];
    if (override) {
      resolved[category] = { ...defaultIconMap[category], ...override };
    }
  }
  return resolved;
}

export function iconFor(iconMap: IconMap, category: IconCategory, key: string): string {
  return iconMap[category]?.[key] ?? fallbackIcon;
}

export function labelFor(category: IconCategory, key: string): string {
  return defaultIconLabels[category]?.[key] ?? key;
}
