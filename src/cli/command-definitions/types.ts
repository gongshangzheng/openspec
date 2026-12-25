export type ScopeKind = 'entity' | 'cross-entity' | 'tool' | 'page-host' | 'guidance';

export type CrossEntityReason =
  | 'cross-artifact-transaction'
  | 'decision-resolution'
  | 'cross-entity-diagnostic';

export type VisibilityRule = 'always' | 'research-enabled' | 'automation-merged';

export interface OptionSpec {
  readonly flags: string;
  readonly description: string;
  readonly mode: 'value' | 'boolean' | 'negative' | 'repeat' | 'required-value';
  readonly choices?: readonly string[];
}

export interface CommandSpec {
  readonly path: readonly string[];
  readonly args: string;
  readonly description: string;
  readonly options: readonly OptionSpec[];
  readonly examples: readonly string[];
  readonly scope: string;
  readonly scopeKind: ScopeKind;
  readonly crossEntityReason?: CrossEntityReason;
  readonly visibility: VisibilityRule;
  readonly code: string;
}

export interface ScopeSpec {
  readonly name: string;
  readonly scopeKind: ScopeKind;
  readonly description: string;
  readonly verbs: readonly { readonly name: string; readonly description: string }[];
  readonly crossEntityReason?: CrossEntityReason;
}

export interface CommandRegistry {
  readonly scopes: readonly ScopeSpec[];
  readonly commands: readonly CommandSpec[];
}
