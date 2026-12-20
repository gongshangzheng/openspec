import { promises as fs } from 'fs';
import path from 'path';
import {
  getListedTaskProgress,
  formatTaskStatus,
  type InvalidTaskFileDiagnostic,
} from '../utils/task-progress.js';
import { readFileSync, type Dirent } from 'fs';
import { MarkdownParser } from './parsers/markdown-parser.js';
import { readOrgMainSpec } from './parsers/org-structure.js';
import { mainSpecFormat, specFilenameFor } from '../utils/change-utils.js';
import type { RootOutput } from './root-selection.js';
import { discoverSpecFiles } from '../utils/spec-discovery.js';
import { readProjectConfig } from './project-config.js';
import {
  describeNestedChange,
  findNestedChanges,
  type NestedChangeFinding,
} from '../utils/nested-change.js';

interface ChangeInfo {
  name: string;
  completedTasks: number;
  totalTasks: number;
  /** Native Org trees: grouping parents, which never execute or close. */
  parentCount?: number;
  lastModified: Date;
  archived: boolean;
  /** Set when the entry is a namespace folder rather than a change (#1846). */
  nested?: string[];
  invalidTasks?: InvalidTaskFileDiagnostic;
}

interface ListOptions {
  sort?: 'recent' | 'name';
  json?: boolean;
  root?: RootOutput;
  archived?: boolean;
  all?: boolean;
}

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

/**
 * An entry that cannot be dated because it no longer resolves: it was removed
 * after `readdir` listed it, or it is a symlink whose target is missing (an
 * Emacs `.#file` lock) or that loops back on itself.
 */
function isUnresolvableEntryError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ELOOP';
}

async function readChangeDirectoryEntries(changesDir: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(changesDir, { withFileTypes: true });
  } catch (error) {
    if (isMissingPathError(error)) return [];
    throw error;
  }
}

/**
 * Get the most recent modification time of any file in a directory (recursive).
 * Falls back to the directory's own mtime if no files are found.
 * Archived links use their own mtime: moving a change can break relative targets.
 */
async function getLastModified(dirPath: string, archived: boolean = false): Promise<Date> {
  async function walk(dir: string): Promise<Date | null> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const times = await Promise.all(entries.map(async (entry): Promise<Date | null> => {
      const fullPath = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) {
          return await walk(fullPath);
        }
        const stat = archived && entry.isSymbolicLink()
          ? await fs.lstat(fullPath)
          : await fs.stat(fullPath);
        return stat.mtime;
      } catch (error) {
        // Skip the one entry rather than fail the listing of every change.
        if (!isUnresolvableEntryError(error)) throw error;
        return null;
      }
    }));
    let latest: Date | null = null;
    for (const time of times) {
      if (time !== null && (latest === null || time > latest)) latest = time;
    }
    return latest;
  }

  const latest = await walk(dirPath);

  // If no files found, use the directory's own modification time
  if (latest === null) {
    const dirStat = await fs.stat(dirPath);
    return dirStat.mtime;
  }

  return latest;
}

/**
 * Format a date as relative time (e.g., "2 hours ago", "3 days ago")
 */
function formatRelativeTime(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSecs = Math.floor(diffMs / 1000);
  const diffMins = Math.floor(diffSecs / 60);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffDays > 30) {
    return date.toLocaleDateString();
  } else if (diffDays > 0) {
    return `${diffDays}d ago`;
  } else if (diffHours > 0) {
    return `${diffHours}h ago`;
  } else if (diffMins > 0) {
    return `${diffMins}m ago`;
  } else {
    return 'just now';
  }
}

export class ListCommand {
  async execute(targetPath: string = '.', mode: 'changes' | 'specs' = 'changes', options: ListOptions = {}): Promise<void> {
    const { sort = 'recent', json = false, root, archived = false, all = false } = options;

    if (mode === 'specs' && (archived || all)) {
      throw new Error('--archived and --all can only be used when listing changes.');
    }

    if (mode === 'changes') {
      const changesDir = path.join(targetPath, 'openspec', 'changes');
      const archiveDir = path.join(changesDir, 'archive');
      const includeArchived = archived || all;

      // Read the parent even for --archived: Windows can report ENOENT for
      // changes/archive when changes is a file, hiding a malformed root.
      const entries = await readChangeDirectoryEntries(changesDir);
      const activeDirs = !archived || all ? entries
        .filter(entry => entry.isDirectory() && entry.name !== 'archive')
        .map(entry => ({ name: entry.name, parent: changesDir, archived: false })) : [];
      const archiveEntries = includeArchived ? await readChangeDirectoryEntries(archiveDir) : [];
      const archivedDirs = archiveEntries
        .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
        .map(entry => ({ name: entry.name, parent: archiveDir, archived: true }));
      const changeDirs = [...activeDirs, ...archivedDirs];

      if (changeDirs.length === 0) {
        if (json) {
          console.log(JSON.stringify({ changes: [], ...(root ? { root } : {}) }, null, 2));
        } else {
          console.log(all ? 'No changes found.' : archived ? 'No archived changes found.' : 'No active changes found.');
        }
        return;
      }

      // A directory that only wraps nested change directories is still listed -
      // hiding it would hide a real change whenever the probe is wrong - but it
      // is listed as what it is, so the nesting stops failing silently (#1846).
      const nestedFindings = await findNestedChanges(
        changesDir,
        activeDirs.map((changeDir) => changeDir.name)
      );
      const nestedByName = new Map<string, NestedChangeFinding>(
        nestedFindings.map((finding) => [finding.name, finding])
      );

      // One run resolves many changes under a constant root: share schema
      // resolution caches and overlap per-change file I/O with a bounded pool.
      let projectConfig = null;
      try {
        projectConfig = readProjectConfig(targetPath);
      } catch {
        projectConfig = null;
      }
      const caches = {
        schemaGlob: new Map<string, string | undefined>(),
        schemaObjects: new Map(),
        changeSchemas: new Map<string, string>(),
        projectConfig,
      };
      const results: Array<ChangeInfo | undefined> = new Array(changeDirs.length);
      let nextChangeIndex = 0;
      const worker = async (): Promise<void> => {
        while (nextChangeIndex < changeDirs.length) {
          const index = nextChangeIndex;
          nextChangeIndex += 1;
          const changeDir = changeDirs[index];
          const changePath = path.join(changeDir.parent, changeDir.name);
          const [progress, lastModified] = await Promise.all([
            getListedTaskProgress(changeDir.parent, changeDir.name, targetPath, caches),
            getLastModified(changePath, changeDir.archived),
          ]);
          const nested = !changeDir.archived ? nestedByName.get(changeDir.name)?.nested : undefined;
          results[index] = {
            name: changeDir.name,
            completedTasks: progress.completed,
            parentCount: progress.parentCount,
            totalTasks: progress.total,
            lastModified,
            archived: changeDir.archived,
            ...(nested ? { nested } : {}),
            ...(!nested && progress.invalid ? { invalidTasks: progress.invalid } : {})
          };
        }
      };
      const workerCount = Math.min(8, changeDirs.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      const changes: ChangeInfo[] = results.filter((entry): entry is ChangeInfo => entry !== undefined);

      // Sort by preference (default: recent first)
      if (sort === 'recent') {
        changes.sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());
      } else {
        changes.sort((a, b) => a.name.localeCompare(b.name));
      }

      // JSON output for programmatic use
      if (json) {
        const jsonOutput = changes.map(c => ({
          name: c.name,
          completedTasks: c.completedTasks,
          totalTasks: c.totalTasks,
          lastModified: c.lastModified.toISOString(),
          status: c.invalidTasks
            ? 'invalid-tasks'
            : c.totalTasks === 0
              ? 'no-tasks'
              : c.completedTasks === c.totalTasks
                ? 'complete'
                : 'in-progress',
          ...(includeArchived ? { archived: c.archived } : {}),
          ...(c.nested ? { nested: c.nested } : {}),
          ...(c.invalidTasks ? { invalidTasks: c.invalidTasks } : {})
        }));
        // Additive: the entries keep their shape so existing consumers are
        // unaffected, and the nesting is reported alongside them.
        type ListWarning =
          | { code: 'nested_change_directory'; name: string; nested: string[]; message: string }
          | { code: 'invalid_tasks_file'; name: string; path: string; message: string };
        const warnings: ListWarning[] = [
          ...nestedFindings.map((finding) => ({
            code: 'nested_change_directory' as const,
            name: finding.name,
            nested: finding.nested,
            message: describeNestedChange(finding)
          })),
          ...changes
            .filter((change): change is ChangeInfo & { invalidTasks: InvalidTaskFileDiagnostic } => Boolean(change.invalidTasks))
            .map((change) => ({
              code: 'invalid_tasks_file' as const,
              name: change.name,
              path: change.invalidTasks.path,
              message: change.invalidTasks.message
            }))
        ];
        console.log(JSON.stringify({
          changes: jsonOutput,
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(root ? { root } : {})
        }, null, 2));
        return;
      }

      // Display results
      const groups = [
        { heading: 'Changes:', changes: changes.filter(change => !change.archived) },
        { heading: 'Archived Changes:', changes: changes.filter(change => change.archived) }
      ].filter(group => group.changes.length > 0);
      for (const [index, group] of groups.entries()) {
        if (index > 0) console.log('');
        console.log(group.heading);
        const padding = '  ';
        const nameWidth = Math.max(...group.changes.map(c => c.name.length));
        for (const change of group.changes) {
          const paddedName = change.name.padEnd(nameWidth);
          const status = change.nested
            ? 'not a change'
            : change.invalidTasks
              ? 'invalid tasks'
              : formatTaskStatus({
                  total: change.totalTasks,
                  completed: change.completedTasks,
                  ...(change.parentCount ? { parentCount: change.parentCount } : {}),
                });
          const timeAgo = formatRelativeTime(change.lastModified);
          console.log(`${padding}${paddedName}     ${status.padEnd(12)}  ${timeAgo}`);
        }
      }
      for (const finding of nestedFindings) {
        console.log('');
        console.log(`Warning: ${describeNestedChange(finding)}`);
      }
      for (const change of changes) {
        if (!change.invalidTasks) continue;
        console.log('');
        console.log(`Warning: ${change.name}: invalid tasks file: ${change.invalidTasks.message}`);
      }
      return;
    }

    // specs mode
    const specsDir = path.join(targetPath, 'openspec', 'specs');
    try {
      await fs.access(specsDir);
    } catch {
      if (json) {
        console.log(JSON.stringify({ specs: [], ...(root ? { root } : {}) }, null, 2));
      } else {
        console.log('No specs found.');
      }
      return;
    }

    const format = mainSpecFormat(targetPath);
    const discovered = await discoverSpecFiles(specsDir, specFilenameFor(format));
    if (discovered.length === 0) {
      if (json) {
        console.log(JSON.stringify({ specs: [], ...(root ? { root } : {}) }, null, 2));
      } else {
        console.log('No specs found.');
      }
      return;
    }

    type SpecInfo = { id: string; requirementCount: number };
    const specs: SpecInfo[] = [];
    for (const { id, specFile } of discovered) {
      try {
        const content = readFileSync(specFile, 'utf-8');
        const spec = format === 'org' ? readOrgMainSpec(content, id).spec : new MarkdownParser(content).parseSpec(id);
        specs.push({ id, requirementCount: spec.requirements.length });
      } catch {
        // If spec cannot be read or parsed, include with 0 count
        specs.push({ id, requirementCount: 0 });
      }
    }

    specs.sort((a, b) => a.id.localeCompare(b.id));

    if (json) {
      console.log(JSON.stringify({ specs, ...(root ? { root } : {}) }, null, 2));
      return;
    }

    console.log('Specs:');
    const padding = '  ';
    const nameWidth = Math.max(...specs.map(s => s.id.length));
    for (const spec of specs) {
      const padded = spec.id.padEnd(nameWidth);
      console.log(`${padding}${padded}     requirements ${spec.requirementCount}`);
    }
  }
}
