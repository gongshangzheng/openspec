import type { SlotContext, SlotName, SlotRenderer, SpecVizSlots } from '../index.js';

export const slotNames = [
  'node',
  'edge',
  'toolbar',
  'inspector',
  'minimap',
  'replayDock',
  'header',
  'help',
  'settings',
  'empty',
  'loading',
  'error'
] as const satisfies readonly SlotName[];

export interface GenericSlotContent {
  readonly title: string;
  readonly detail: string;
}

export const genericSlotContent: Readonly<Partial<Record<SlotName, GenericSlotContent>>> = {
  header: { title: 'Graph view', detail: 'Task graph and model diagnostics' },
  help: { title: 'Help', detail: 'Navigate nodes, inspect edges, and switch views' },
  settings: { title: 'Settings', detail: 'Theme, layout, and view preferences' },
  empty: { title: 'No data', detail: 'Load a graph snapshot to begin' },
  loading: { title: 'Loading graph', detail: 'Waiting for graph data' },
  error: { title: 'Unable to load graph', detail: 'Inspect the data source and retry' }
};

export function isSlotName(value: string): value is SlotName {
  return (slotNames as readonly string[]).includes(value);
}

export function resolveSlot(slots: SpecVizSlots | undefined, name: SlotName): SlotRenderer | undefined {
  const provided = slots?.[name];
  if (provided) {
    return provided;
  }
  const content = genericSlotContent[name];
  if (!content) {
    return undefined;
  }
  return () => content;
}

export function providedSlotNames(slots: SpecVizSlots): readonly SlotName[] {
  return slotNames.filter((name) => typeof slots[name] === 'function');
}

export type { SlotContext, SlotName, SlotRenderer, SpecVizSlots };
