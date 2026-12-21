import * as path from 'node:path';
import { loadProjectedOrgTaskGraph, type LoadProjectedOrgTaskGraphResult } from './org-task-graph.js';
import { resolveArtifactOutputPath, resolveSchema } from './artifact-graph/index.js';
import { resolveSchemaForChange } from '../utils/change-metadata.js';
import { resolveSchemaArtifactFormat } from '../utils/change-utils.js';
import { resolvePlanningDir } from './project-dir.js';

export interface OrgTaskGraphChangeRecord {
  name: string;
  status: 'ready' | 'unsupported' | 'invalid';
  reason?: string;
  leafCount?: number;
  deliveredLeafCount?: number;
  closedLeafCount?: number;
  incompleteLeafCount?: number;
}

export type OrgTaskGraphChangeLoader = (
  changeDir: string,
  sourcePath: string
) => Promise<LoadProjectedOrgTaskGraphResult>;

/**
 * Builds a stable, read-only registry of changes under one OpenSpec planning root.
 * Individual schema, manifest, parse, and graph-load failures are represented as
 * unavailable records so one malformed change cannot hide its neighbors.
 */
export async function getOrgTaskGraphChanges(
  planningRoot: string,
  changeNames: readonly string[],
  loadGraph: OrgTaskGraphChangeLoader = (changeDir, sourcePath) =>
    loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' })
): Promise<OrgTaskGraphChangeRecord[]> {
  const changesDir = path.join(planningRoot, resolvePlanningDir({ repoRoot: planningRoot }), 'changes');
  const sortedNames = [...new Set(changeNames)].sort(compareNames);
  const records = await Promise.all(
    sortedNames.map(async (name): Promise<OrgTaskGraphChangeRecord> => {
      const changeDir = path.join(changesDir, name);
      try {
        const schemaName = resolveSchemaForChange(changeDir, undefined, planningRoot);
        if (resolveSchemaArtifactFormat(schemaName, planningRoot) !== 'org') {
          return {
            name,
            status: 'unsupported',
            reason: `Change uses schema '${schemaName}', which does not use the Org workflow.`,
          };
        }
        const schema = resolveSchema(schemaName, planningRoot);
        const tracks = schema.apply?.tracks;
        const taskArtifact = tracks
          ? schema.artifacts.find((artifact) => artifact.generates === tracks)
          : schema.artifacts.find((artifact) => artifact.id === 'tasks');
        if (!taskArtifact) {
          return {
            name,
            status: 'invalid',
            reason: `Schema '${schemaName}' does not declare its Org task manifest.`,
          };
        }
        const sourcePath = resolveArtifactOutputPath(changeDir, taskArtifact.generates);
        const loaded = await loadGraph(changeDir, sourcePath);
        if (loaded.missing) {
          return {
            name,
            status: 'invalid',
            reason: `Org task manifest is missing: ${loaded.sourcePath}`,
          };
        }
        const { leafCount, deliveredLeafCount, closedLeafCount, incompleteLeafCount } =
          loaded.graph.summary;
        return {
          name,
          status: 'ready',
          leafCount,
          deliveredLeafCount,
          closedLeafCount,
          incompleteLeafCount,
        };
      } catch (error) {
        return {
          name,
          status: 'invalid',
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    })
  );
  return records;
}

export interface SelectInitialOrgTaskGraphChangeOptions {
  requestedChange?: string;
  cwd?: string;
}

/**
 * Returns an explicit selection when supplied. Otherwise, preselects only when
 * cwd is nested inside exactly one change directory; the planning root itself
 * and the changes directory intentionally do not imply a selection.
 */
export function selectInitialOrgTaskGraphChange(
  planningRoot: string,
  changes: readonly OrgTaskGraphChangeRecord[],
  options: SelectInitialOrgTaskGraphChangeOptions = {}
): string | undefined {
  if (options.requestedChange !== undefined) return options.requestedChange;

  const cwd = path.resolve(options.cwd ?? process.cwd());
  const changesDir = path.join(planningRoot, resolvePlanningDir({ repoRoot: planningRoot }), 'changes');
  const containing = changes.filter(({ name }) =>
    isPathWithin(path.join(changesDir, name), cwd)
  );
  return containing.length === 1 ? containing[0].name : undefined;
}

function isPathWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
