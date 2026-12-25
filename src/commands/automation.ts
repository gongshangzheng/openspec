import {
  formatAutomationIssues,
  formatAutomationTrigger,
  listAutomations,
  readAutomationFile,
  type AutomationTrigger,
} from '../core/automation.js';
import { resolveRootForCommand } from '../core/root-selection.js';

export interface AutomationListOptions {
  json?: boolean;
  store?: string;
}

export interface AutomationShowOptions {
  full?: boolean;
  json?: boolean;
  store?: string;
}

export interface AutomationListItem {
  id: string;
  path: string;
  title: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  nodeCount: number;
}

export interface AutomationShowNode {
  id: string;
  title: string;
  keyword?: string;
  line: number;
  properties?: Record<string, string>;
}

export interface AutomationShowOutput {
  id: string;
  path: string;
  definitionId: string;
  title: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  nodeCount: number;
  nodes: AutomationShowNode[];
  properties?: Record<string, string>;
}

export async function automationListCommand(options: AutomationListOptions = {}): Promise<void> {
  const root = await resolveRootForCommand(
    { store: options.store },
    {
      json: options.json,
      failurePayload: { automations: [], root: null },
    }
  );
  if (!root) {
    return;
  }

  const { automations, issues } = await listAutomations(root.path);
  if (issues.length > 0) {
    throw new Error(formatAutomationIssues(issues));
  }

  const items: AutomationListItem[] = automations.map((automation) => ({
    id: automation.id,
    path: automation.relativePath,
    title: automation.definition.title,
    trigger: automation.definition.trigger,
    enabled: automation.definition.enabled,
    nodeCount: automation.definition.nodes.length,
  }));

  if (options.json) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }

  if (items.length === 0) {
    console.log('No automations found');
    return;
  }

  for (const item of items) {
    const state = item.enabled ? 'enabled' : 'disabled';
    console.log(
      `${item.id}: ${item.title} (${formatAutomationTrigger(item.trigger)}, ${state}, ${item.nodeCount} nodes)`
    );
  }
}

export async function automationShowCommand(
  autoId: string,
  options: AutomationShowOptions = {}
): Promise<void> {
  const root = await resolveRootForCommand(
    { store: options.store },
    {
      json: options.json,
      failurePayload: { automation: null },
    }
  );
  if (!root) {
    return;
  }

  const { automation, issues } = await readAutomationFile(root.path, autoId);
  if (!automation) {
    throw new Error(formatAutomationIssues(issues));
  }

  const { definition } = automation;
  const full = options.full === true;
  const output: AutomationShowOutput = {
    id: automation.id,
    path: automation.relativePath,
    definitionId: definition.definitionId,
    title: definition.title,
    trigger: definition.trigger,
    enabled: definition.enabled,
    nodeCount: definition.nodes.length,
    nodes: definition.nodes.map((node) => ({
      id: node.id,
      title: node.title,
      ...(node.keyword !== undefined ? { keyword: node.keyword } : {}),
      line: node.line,
      ...(full ? { properties: node.properties } : {}),
    })),
    ...(full ? { properties: definition.properties } : {}),
  };

  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`Automation: ${output.id} (${output.path})`);
  console.log(`Title: ${output.title}`);
  console.log(`Definition ID: ${output.definitionId}`);
  console.log(`Trigger: ${formatAutomationTrigger(output.trigger)}`);
  console.log(`Enabled: ${output.enabled}`);
  if (output.properties) {
    console.log('Properties:');
    for (const [key, value] of Object.entries(output.properties)) {
      console.log(`  :${key}: ${value}`);
    }
  }
  console.log(`Nodes (${output.nodeCount}):`);
  if (output.nodes.length === 0) {
    console.log('  (none)');
    return;
  }
  for (const node of output.nodes) {
    console.log(`  ${node.id}: ${node.title}`);
    if (node.properties) {
      for (const [key, value] of Object.entries(node.properties)) {
        console.log(`    :${key}: ${value}`);
      }
    }
  }
}
