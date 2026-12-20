export {
  MODEL_TARGET_PATTERN,
  isValidModelTarget,
  parseStateMachineModel,
  parseTransitionLabel,
  resolvePersistentModelPath,
  type ModelMetadata,
  type ModelScope,
  type NotePosition,
  type ParseStateMachineOptions,
  type ParseStateMachineResult,
  type ParsedStateMachineModel,
  type PathContainmentApi,
  type StateMachineNode,
  type StateMachineNote,
  type StateMachineTransition,
  type TransitionLabelParseResult,
} from './state-machine-parser.js';

export {
  MODEL_VIEW_SIDECAR_FILENAME,
  checkForbiddenModelViewSidecar,
  checkStateMachineModel,
  checkStateMachineModelFile,
  type CheckStateMachineOptions,
  type StateMachineCheckResult,
} from './state-machine-checker.js';
