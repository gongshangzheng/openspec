import path from 'path';
import type { ValidationIssue } from '../validation/types.js';
import { FileSystemUtils } from '../../utils/file-system.js';

export type ModelScope = 'persistent' | 'ephemeral';
export type NotePosition = 'left' | 'right';

export interface ModelMetadata {
  scope: ModelScope;
  target?: string;
  line?: number;
  explicit: boolean;
}

export interface StateMachineNote {
  targetId: string;
  position: NotePosition;
  text: string;
  line: number;
  endLine: number;
}

export interface StateMachineNode {
  id: string;
  label: string;
  description?: string;
  line: number;
  parentId?: string;
  isComposite?: boolean;
}

export interface StateMachineTransition {
  from: string;
  to: string;
  rawLabel?: string;
  event?: string;
  guard?: string;
  effect?: string;
  note?: string;
  line: number;
  scopeId?: string;
}

export interface ParsedStateMachineModel {
  filePath: string;
  hasDiagramHeader: boolean;
  metadata: ModelMetadata;
  direction?: string;
  states: StateMachineNode[];
  transitions: StateMachineTransition[];
  notes: StateMachineNote[];
}

export interface ParseStateMachineResult {
  model: ParsedStateMachineModel;
  issues: ValidationIssue[];
}

export interface ParseStateMachineOptions {
  filePath?: string;
}

export interface TransitionLabelParseResult {
  event?: string;
  guard?: string;
  effect?: string;
  note?: string;
  issues: ValidationIssue[];
}

export type PathContainmentApi = Pick<
  typeof path,
  'join' | 'resolve' | 'relative' | 'isAbsolute' | 'sep'
>;

export const MODEL_TARGET_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const PSEUDO_STATE = '[*]';
const CONTROL_CHAR_PATTERN = /[\x00-\x1F\x7F]/;
const METADATA_DIRECTIVE_PATTERN = /^%%\s*openspec-model\s*:(.*)$/i;
const NOTE_SINGLE_LINE_PATTERN = /^note\s+(right|left)\s+of\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/i;
const NOTE_MULTI_LINE_PATTERN = /^note\s+(right|left)\s+of\s+([A-Za-z0-9_-]+)\s*$/i;
const END_NOTE_PATTERN = /^end\s+note$/i;
const DIRECTION_PATTERN = /^direction\s+(LR|RL|TB|TD|BT)$/i;
const STATE_ALIAS_PATTERN = /^state\s+"((?:[^"\\]|\\.)*)"\s+as\s+([A-Za-z0-9_-]+)\s*(\{)?$/;
const STATE_COMPOSITE_PATTERN = /^state\s+([A-Za-z0-9_-]+)\s*\{$/;
const STATE_SIMPLE_PATTERN = /^state\s+([A-Za-z0-9_-]+)(?:\s*<<(choice|fork|join)>>)?$/;
const STATE_PSEUDO_ALIAS_PATTERN = /^state\s+.*\bas\s+\[\*\]/;
const TRANSITION_PATTERN =
  /^(\[\*\]|[A-Za-z0-9_-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_-]+)(?:\s*:\s*(.*))?$/;
const STATE_LABEL_PATTERN = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/;
const PSEUDO_LABEL_PATTERN = /^\[\*\]\s*:/;

export function isValidModelTarget(target: string): boolean {
  return MODEL_TARGET_PATTERN.test(target);
}

export function resolvePersistentModelPath(
  modelsDir: string,
  target: string,
  pathApi?: PathContainmentApi,
): string {
  if (!isValidModelTarget(target)) {
    throw new Error(
      `Invalid persistent model target "${target}": must be kebab-case without path separators or traversal segments.`,
    );
  }

  const activePath = pathApi ?? path;
  const resolvedModelsDir = activePath.resolve(modelsDir);
  const candidatePath = activePath.join(resolvedModelsDir, `${target}.mmd`);
  const relative = activePath.relative(resolvedModelsDir, candidatePath);

  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${activePath.sep}`) ||
    activePath.isAbsolute(relative)
  ) {
    throw new Error(`Model target "${target}" escapes models directory: ${candidatePath}`);
  }

  if (pathApi === undefined) {
    FileSystemUtils.assertPathWithin(resolvedModelsDir, candidatePath);
  }

  return candidatePath;
}

function hasBalancedInnerDelimiters(expression: string): boolean {
  const stack: string[] = [];
  const closingToOpening: Record<string, string> = { ')': '(', '}': '{' };

  for (const ch of expression) {
    if (ch === '(' || ch === '{') {
      stack.push(ch);
    } else if (ch === ')' || ch === '}') {
      if (stack.pop() !== closingToOpening[ch]) {
        return false;
      }
    }
  }

  return stack.length === 0;
}

export function parseTransitionLabel(
  rawLabel: string,
  filePath: string,
  line: number,
): TransitionLabelParseResult {
  const issues: ValidationIssue[] = [];
  const hashIndex = rawLabel.indexOf('#');
  const note = hashIndex >= 0 ? rawLabel.slice(hashIndex + 1).trim() || undefined : undefined;
  const body = (hashIndex >= 0 ? rawLabel.slice(0, hashIndex) : rawLabel).trim();

  if (body.length === 0) {
    return { note, issues };
  }

  const guardBlocks: Array<{ start: number; end: number }> = [];
  let openStart = -1;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '[') {
      if (openStart >= 0) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line,
          message:
            'Nested or unclosed "[" inside transition guard. Close the guard with a single "[condition]" block.',
        });
        return { note, issues };
      }
      openStart = i;
    } else if (ch === ']') {
      if (openStart < 0) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line,
          message:
            'Unmatched closing "]" in transition label. Wrap the guard expression in matching "[condition]" brackets.',
        });
        return { note, issues };
      }
      guardBlocks.push({ start: openStart, end: i });
      openStart = -1;
    }
  }

  if (openStart >= 0) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line,
      message:
        'Unclosed guard bracket "[" in transition label. Close the guard expression with "]".',
    });
    return { note, issues };
  }

  if (guardBlocks.length > 1) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line,
      message:
        'Multiple "[guard]" blocks on a single transition are not allowed. Combine conditions into one "[guard]" block.',
    });
    return { note, issues };
  }

  if (guardBlocks.length === 1) {
    const { start, end } = guardBlocks[0];
    const beforeGuard = body.slice(0, start);
    const guardRaw = body.slice(start + 1, end);
    const afterGuard = body.slice(end + 1).trim();

    if (beforeGuard.includes('/')) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line,
        message:
          'Guard "[...]" must appear before "/ effect". Rewrite the label as "event [guard] / effect".',
      });
      return { note, issues };
    }

    if (CONTROL_CHAR_PATTERN.test(guardRaw)) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line,
        message:
          'Guard expression contains an illegal control character. Use plain spaces inside "[guard]".',
      });
      return { note, issues };
    }

    const guard = guardRaw.trim();
    if (guard.length === 0) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line,
        message:
          'Empty guard "[]" is not allowed. Provide a non-empty condition inside "[guard]" or omit the brackets.',
      });
      return { note, issues };
    }

    if (!hasBalancedInnerDelimiters(guard)) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line,
        message: `Guard "[${guard}]" contains unbalanced parentheses or braces. Balance all delimiters inside "[guard]".`,
      });
      return { note, issues };
    }

    const event = beforeGuard.trim() || undefined;
    let effect: string | undefined;

    if (afterGuard.length > 0) {
      if (!afterGuard.startsWith('/')) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line,
          message:
            'Unexpected text after "[guard]". Prefix transition effects with "/" (e.g., "event [guard] / effect").',
        });
        return { event, guard, note, issues };
      }

      effect = afterGuard.slice(1).trim();
      if (effect.length === 0) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line,
          message: 'Empty effect after "/". Provide an effect name or remove the trailing "/".',
        });
        return { event, guard, note, issues };
      }
    }

    return { event, guard, effect, note, issues };
  }

  const slashIndex = body.indexOf('/');
  if (slashIndex < 0) {
    return { event: body, note, issues };
  }

  const event = body.slice(0, slashIndex).trim() || undefined;
  const effect = body.slice(slashIndex + 1).trim();
  if (effect.length === 0) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line,
      message: 'Empty effect after "/". Provide an effect name or remove the trailing "/".',
    });
    return { event, note, issues };
  }

  return { event, effect, note, issues };
}

function parseMetadataDirective(
  rawDirective: string,
  filePath: string,
  line: number,
  issues: ValidationIssue[],
): ModelMetadata {
  const tokens = rawDirective.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line,
      message:
        'Empty "%% openspec-model:" header. Specify "scope=ephemeral" or "scope=persistent target=<kebab-id>".',
    });
    return { scope: 'ephemeral', line, explicit: true };
  }

  const fields = new Map<string, string>();
  for (const token of tokens) {
    const eqIndex = token.indexOf('=');
    if (eqIndex <= 0 || eqIndex === token.length - 1) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line,
        message: `Invalid metadata token "${token}" in "%% openspec-model:" header. Use "key=value" pairs.`,
      });
      continue;
    }

    const key = token.slice(0, eqIndex).toLowerCase();
    const value = token.slice(eqIndex + 1);
    if (key !== 'scope' && key !== 'target') {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line,
        message: `Unknown metadata key "${key}" in "%% openspec-model:" header. Allowed keys are "scope" and "target".`,
      });
      continue;
    }

    if (fields.has(key)) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line,
        message: `Duplicate metadata key "${key}" in "%% openspec-model:" header.`,
      });
      continue;
    }

    fields.set(key, value);
  }

  const scopeValue = fields.get('scope');
  let scope: ModelScope = 'ephemeral';
  if (scopeValue === 'persistent' || scopeValue === 'ephemeral') {
    scope = scopeValue;
  } else if (scopeValue !== undefined) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line,
      message: `Invalid model scope "${scopeValue}". Expected "scope=persistent" or "scope=ephemeral".`,
    });
  } else {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line,
      message:
        'Missing "scope" in "%% openspec-model:" header. Specify "scope=persistent" or "scope=ephemeral".',
    });
  }

  const target = fields.get('target');
  if (target !== undefined && !isValidModelTarget(target)) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line,
      message: `Invalid model target "${target}". Use kebab-case (e.g. "change-lifecycle") with no path separators, drive letters, or ".." segments.`,
    });
  }

  if (scope === 'persistent' && target === undefined) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line,
      message:
        'Persistent model requires "target=<kebab-id>" in "%% openspec-model:" header to map to openspec/models/<target>.mmd.',
    });
  }

  return { scope, target, line, explicit: true };
}

function normalizeNoteLines(lines: string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start++;
  while (end > start && lines[end - 1].trim() === '') end--;

  const body = lines.slice(start, end);
  if (body.length === 0) {
    return '';
  }

  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of body) {
    if (line.trim() === '') continue;
    const indent = line.length - line.trimStart().length;
    if (indent < minIndent) {
      minIndent = indent;
    }
  }

  const strip = Number.isFinite(minIndent) ? minIndent : 0;
  return body
    .map((line) => (line.trim() === '' ? '' : line.slice(strip).trimEnd()))
    .join('\n');
}

function unescapeQuotedLabel(raw: string): string {
  return raw.replace(/\\(["\\])/g, '$1');
}

export function parseStateMachineModel(
  content: string,
  options?: ParseStateMachineOptions,
): ParseStateMachineResult {
  const filePath = options?.filePath ? path.normalize(options.filePath) : 'model.mmd';
  const normalizedContent = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const lines = normalizedContent.split(/\r?\n/);

  const issues: ValidationIssue[] = [];
  const stateMap = new Map<string, StateMachineNode>();
  const transitions: StateMachineTransition[] = [];
  const notes: StateMachineNote[] = [];
  const compositeStack: Array<{ id: string; line: number }> = [];

  let metadata: ModelMetadata = { scope: 'ephemeral', explicit: false };
  let hasDiagramHeader = false;
  let direction: string | undefined;
  let activeNote: { targetId: string; position: NotePosition; line: number; lines: string[] } | null =
    null;

  const ensureState = (
    id: string,
    line: number,
    explicitLabel?: string,
    isComposite?: boolean,
  ): void => {
    const parentId = compositeStack.length > 0 ? compositeStack[compositeStack.length - 1].id : undefined;
    const existing = stateMap.get(id);

    if (!existing) {
      stateMap.set(id, {
        id,
        label: explicitLabel ?? id,
        line,
        ...(parentId ? { parentId } : {}),
        ...(isComposite ? { isComposite: true } : {}),
      });
      return;
    }

    if (explicitLabel !== undefined) {
      existing.label = explicitLabel;
    }
    if (isComposite) {
      existing.isComposite = true;
    }
    if (!existing.parentId && parentId && parentId !== id) {
      existing.parentId = parentId;
    }
  };

  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    const rawLine = lines[index];
    const trimmed = rawLine.trim();

    // Note bodies hold arbitrary prose and must bypass diagram/guard parsing.
    if (activeNote) {
      if (END_NOTE_PATTERN.test(trimmed)) {
        notes.push({
          targetId: activeNote.targetId,
          position: activeNote.position,
          text: normalizeNoteLines(activeNote.lines),
          line: activeNote.line,
          endLine: lineNumber,
        });
        activeNote = null;
      } else {
        activeNote.lines.push(rawLine);
      }
      continue;
    }

    if (trimmed.length === 0) {
      continue;
    }

    const metadataMatch = trimmed.match(METADATA_DIRECTIVE_PATTERN);
    if (metadataMatch) {
      if (hasDiagramHeader) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: lineNumber,
          message:
            '"%% openspec-model:" metadata header must appear before "stateDiagram-v2".',
        });
      } else if (metadata.explicit) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: lineNumber,
          message: 'Duplicate "%% openspec-model:" metadata header. Declare it at most once.',
        });
      } else {
        metadata = parseMetadataDirective(metadataMatch[1], filePath, lineNumber, issues);
      }
      continue;
    }

    if (trimmed.startsWith('%%')) {
      continue;
    }

    if (!hasDiagramHeader) {
      if (trimmed === 'stateDiagram-v2') {
        hasDiagramHeader = true;
      } else {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: lineNumber,
          message: `Expected "stateDiagram-v2" as the first diagram directive, found "${trimmed}".`,
        });
        return {
          model: {
            filePath,
            hasDiagramHeader: false,
            metadata,
            states: [],
            transitions: [],
            notes: [],
          },
          issues,
        };
      }
      continue;
    }

    if (trimmed === 'stateDiagram-v2') {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: lineNumber,
        message: 'Duplicate "stateDiagram-v2" directive.',
      });
      continue;
    }

    if (trimmed === '}') {
      if (compositeStack.length === 0) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: lineNumber,
          message: 'Unmatched closing brace "}" with no open composite state block.',
        });
      } else {
        compositeStack.pop();
      }
      continue;
    }

    const singleNoteMatch = trimmed.match(NOTE_SINGLE_LINE_PATTERN);
    if (singleNoteMatch) {
      notes.push({
        targetId: singleNoteMatch[2],
        position: singleNoteMatch[1].toLowerCase() as NotePosition,
        text: singleNoteMatch[3].trim(),
        line: lineNumber,
        endLine: lineNumber,
      });
      continue;
    }

    const multiNoteMatch = trimmed.match(NOTE_MULTI_LINE_PATTERN);
    if (multiNoteMatch) {
      activeNote = {
        targetId: multiNoteMatch[2],
        position: multiNoteMatch[1].toLowerCase() as NotePosition,
        line: lineNumber,
        lines: [],
      };
      continue;
    }

    if (/^note\b/i.test(trimmed)) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: lineNumber,
        message:
          'Invalid note syntax. Use "note right of <StateId>" or "note left of <StateId>" followed by "end note" (or ": <text>").',
      });
      continue;
    }

    const directionMatch = trimmed.match(DIRECTION_PATTERN);
    if (directionMatch) {
      direction = directionMatch[1].toUpperCase();
      continue;
    }

    if (STATE_PSEUDO_ALIAS_PATTERN.test(trimmed)) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: lineNumber,
        message: 'Cannot declare an alias for pseudo-state "[*]".',
      });
      continue;
    }

    const stateAliasMatch = trimmed.match(STATE_ALIAS_PATTERN);
    if (stateAliasMatch) {
      const label = unescapeQuotedLabel(stateAliasMatch[1]).trim();
      const id = stateAliasMatch[2];
      const opensComposite = stateAliasMatch[3] === '{';

      if (label.length === 0) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: lineNumber,
          message: `State label for "${id}" must not be empty.`,
        });
      } else {
        ensureState(id, lineNumber, label, opensComposite);
      }

      if (opensComposite) {
        compositeStack.push({ id, line: lineNumber });
      }
      continue;
    }

    const stateCompositeMatch = trimmed.match(STATE_COMPOSITE_PATTERN);
    if (stateCompositeMatch) {
      const id = stateCompositeMatch[1];
      ensureState(id, lineNumber, undefined, true);
      compositeStack.push({ id, line: lineNumber });
      continue;
    }

    const stateSimpleMatch = trimmed.match(STATE_SIMPLE_PATTERN);
    if (stateSimpleMatch) {
      ensureState(stateSimpleMatch[1], lineNumber);
      continue;
    }

    const transitionMatch = trimmed.match(TRANSITION_PATTERN);
    if (transitionMatch) {
      const from = transitionMatch[1];
      const to = transitionMatch[2];
      const rawLabel = transitionMatch[3];
      const scopeId =
        compositeStack.length > 0 ? compositeStack[compositeStack.length - 1].id : undefined;

      if (from === PSEUDO_STATE && to === PSEUDO_STATE) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: lineNumber,
          message: 'Transition cannot connect "[*]" directly to "[*]".',
        });
        continue;
      }

      if (from !== PSEUDO_STATE) {
        ensureState(from, lineNumber);
      }
      if (to !== PSEUDO_STATE) {
        ensureState(to, lineNumber);
      }

      let parsedLabel: TransitionLabelParseResult = { issues: [] };
      if (rawLabel !== undefined) {
        parsedLabel = parseTransitionLabel(rawLabel, filePath, lineNumber);
        issues.push(...parsedLabel.issues);
      }

      transitions.push({
        from,
        to,
        ...(rawLabel !== undefined ? { rawLabel } : {}),
        ...(parsedLabel.event !== undefined ? { event: parsedLabel.event } : {}),
        ...(parsedLabel.guard !== undefined ? { guard: parsedLabel.guard } : {}),
        ...(parsedLabel.effect !== undefined ? { effect: parsedLabel.effect } : {}),
        ...(parsedLabel.note !== undefined ? { note: parsedLabel.note } : {}),
        line: lineNumber,
        ...(scopeId ? { scopeId } : {}),
      });
      continue;
    }

    if (PSEUDO_LABEL_PATTERN.test(trimmed)) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: lineNumber,
        message: 'Cannot attach a display label to pseudo-state "[*]".',
      });
      continue;
    }

    const stateLabelMatch = trimmed.match(STATE_LABEL_PATTERN);
    if (stateLabelMatch) {
      const id = stateLabelMatch[1];
      const label = stateLabelMatch[2].trim();
      if (label.length === 0) {
        issues.push({
          level: 'ERROR',
          path: filePath,
          line: lineNumber,
          message: `State label for "${id}" must not be empty.`,
        });
      } else {
        ensureState(id, lineNumber, label);
      }
      continue;
    }

    issues.push({
      level: 'ERROR',
      path: filePath,
      line: lineNumber,
      message: `Unrecognized stateDiagram-v2 syntax: "${trimmed}". Use "A --> B : event [guard] / effect", "state \\"Label\\" as ID", "ID : Label", or "note right of ID".`,
    });
  }

  if (activeNote) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: activeNote.line,
      message: `Unclosed note block for state "${activeNote.targetId}". Add "end note" to close it.`,
    });
  }

  for (const openComposite of compositeStack) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: openComposite.line,
      message: `Unclosed composite state block "${openComposite.id}". Add a matching "}".`,
    });
  }

  if (!hasDiagramHeader) {
    issues.push({
      level: 'ERROR',
      path: filePath,
      line: 1,
      message: 'Missing "stateDiagram-v2" header. Start model.mmd with "stateDiagram-v2".',
    });
  }

  for (const note of notes) {
    const node = stateMap.get(note.targetId);
    if (!node) {
      issues.push({
        level: 'ERROR',
        path: filePath,
        line: note.line,
        message: `Note references undeclared state "${note.targetId}". Declare or transition to "${note.targetId}" in the state machine.`,
      });
      continue;
    }

    if (note.text.length > 0) {
      node.description = node.description ? `${node.description}\n\n${note.text}` : note.text;
    }
  }

  return {
    model: {
      filePath,
      hasDiagramHeader,
      metadata,
      ...(direction ? { direction } : {}),
      states: Array.from(stateMap.values()),
      transitions,
      notes,
    },
    issues,
  };
}
