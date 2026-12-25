import {
  researchStageGuidance,
  type ResearchStage,
} from './research-guidance.js';

export const AUDIO_ATTENTION_EXAMPLE = `#+TITLE: Audio Attention Research Example

#+TYP_TODO: QUESTION DEF AXIOM HYP EXP OBS LEMMA CONC JUDGMENT
#+DOMAIN_ID: 1e0a6d51-6f31-4d78-942f-068cf9ad08f1
#+DOMAIN_VERSION: research-v1
#+DOMAIN_SCOPE: audio-attention
#+DOMAIN_READERS: owner,research-agent

# Write this file in Org syntax. Every UUID below resolves to a record in this example.

** QUESTION Does disabling cross-frame attention increase WER?
:PROPERTIES:
:ID: 74a84219-8c95-4660-a0b7-875ef557b4ba
:DOMAIN_ID: 1e0a6d51-6f31-4d78-942f-068cf9ad08f1
:QUESTION: Does disabling cross-frame attention increase word error rate under the fixed corpus?
:METRIC_REF: 39f7a233-24dd-4d29-925f-936b3b74439f
:STOP_CONDITION: Support or refutation reaches the declared sample threshold.
:VERSION: 1
:SOURCE: repo:torcho-spec:docs/audio-research/owner-request.org@094182b
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:

** DEF Word error rate
:PROPERTIES:
:ID: 39f7a233-24dd-4d29-925f-936b3b74439f
:SOURCE: repo:asr-eval:docs/evaluation-spec.org@2a0f4baa
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:

** AXIOM Fixed corpus and training budget
:PROPERTIES:
:ID: afb9dd3f-8141-4b96-a24b-d59f4b1395ec
:SOURCE: artifact:dataset-manifest@2026-12
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:

** HYP Removing cross-frame attention increases WER
:PROPERTIES:
:ID: 79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94
:STATE: researching
:QUESTION: 74a84219-8c95-4660-a0b7-875ef557b4ba
:AUTHOR_ID: research-agent@1
:FROM: afb9dd3f-8141-4b96-a24b-d59f4b1395ec
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:

** EXP Audio attention ablation experiment
:PROPERTIES:
:ID: 902f945b-5180-4cf6-a52f-970c763f6f42
:STATE: planned
:HYP: 79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94
:AUTHOR_ID: research-agent@1
:VARIABLE: attention.cross_frame.enabled false -> true
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:

** LEMMA Single-layer ablation isolates the cross-frame effect
:PROPERTIES:
:ID: 9f2c7a1e-4b3d-4e5f-8a6b-7c8d9e0f1a2b
:FROM: afb9dd3f-8141-4b96-a24b-d59f4b1395ec
:ASSUMES: 39f7a233-24dd-4d29-925f-936b3b74439f
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:

** OBS Planned baseline observation
:PROPERTIES:
:ID: 55bda36f-9988-4992-a1c8-48e6f0473ee3
:ATTR: expected
:AUTHOR_ID: research-agent@1
:SOURCE: artifact:acceptance-plan@2026-12-draft
:OBSERVED_AT: 2026-12-23T00:00:00Z
:EXP: 902f945b-5180-4cf6-a52f-970c763f6f42
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:

** CONC Pending audio conclusion
:PROPERTIES:
:ID: 4e946e50-068a-4f76-a34a-a2a89c09e5e9
:HYP: 79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94
:FROM: 902f945b-5180-4cf6-a52f-970c763f6f42
:AUTHOR_ID: research-agent@1
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:

** JUDGMENT Independent acceptance judgment
:PROPERTIES:
:ID: 7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d
:JUDGE_KIND: program
:JUDGE_ID: acceptance-verifier@1
:TARGET: 4e946e50-068a-4f76-a34a-a2a89c09e5e9
:EVIDENCE: 902f945b-5180-4cf6-a52f-970c763f6f42
:SCOPE: synthetic-noisy-speech@2026-12
:READERS: owner,research-agent
:END:
# Pending: the EXP stays planned and the JUDGMENT has no VERDICT until an actual run finishes.
`;

export const RESEARCH_DOMAIN_TEMPLATE = `#+TITLE: Research Domain

# Org syntax only: write this entire research file in Org syntax. Declare all nine type keywords before the first heading.

#+TYP_TODO: QUESTION DEF AXIOM HYP EXP OBS LEMMA CONC JUDGMENT
#+DOMAIN_ID: 00000000-0000-4000-8000-000000000000
#+DOMAIN_VERSION: research-v1
#+DOMAIN_SCOPE: audio-attention
#+DOMAIN_READERS: owner,research-agent

# Replace the placeholder Domain UUID with a tool-generated one; readers are the widest set a record may inherit.

* QUESTION Does disabling cross-frame attention increase WER?
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000101
:DOMAIN_ID: 00000000-0000-4000-8000-000000000000
:QUESTION: Does disabling cross-frame attention increase word error rate under the fixed corpus?
:METRIC_REF: 00000000-0000-4000-8000-000000000102
:STOP_CONDITION: Support or refutation reaches the declared sample threshold.
:VERSION: 1
:SOURCE: repo:torcho-spec:docs/audio-research/request.org@<commit>
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# The QUESTION is immutable; METRIC_REF points to a DEF record by UUID.

* DEF Word error rate
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000102
:SOURCE: repo:asr-eval:docs/evaluation-spec.org@<commit>
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# A definition is fixed content; correcting it means a new record with a new scope.

* AXIOM Fixed corpus and training budget
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000103
:SOURCE: artifact:dataset-manifest@<version>
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# An axiom records a declared premise; it is not a conclusion.

* HYP Removing cross-frame attention increases WER
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000104
:STATE: researching
:QUESTION: 00000000-0000-4000-8000-000000000101
:AUTHOR_ID: research-agent@1
:FROM: 00000000-0000-4000-8000-000000000103
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# STATE takes exactly one value; FROM names traceable basis records by UUID.

* EXP Audio attention ablation experiment
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000105
:STATE: planned
:HYP: 00000000-0000-4000-8000-000000000104
:AUTHOR_ID: research-agent@1
:VARIABLE: attention.cross_frame.enabled false -> true
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# Keep STATE planned until an actual run starts; never write measured numbers into this plan.

* OBS Planned baseline observation
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000106
:ATTR: expected
:AUTHOR_ID: research-agent@1
:SOURCE: artifact:acceptance-plan@<version>
:OBSERVED_AT: 2026-12-23T00:00:00Z
:EXP: 00000000-0000-4000-8000-000000000105
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# ATTR is expected or anomaly; an anomaly OBS needs an independent review JUDGMENT before it refutes.

* LEMMA Single-layer ablation isolates the cross-frame effect
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000107
:FROM: 00000000-0000-4000-8000-000000000103
:ASSUMES: 00000000-0000-4000-8000-000000000102
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# ASSUMES accepts only DEF or AXIOM targets; FROM accepts any existing record.

* CONC Pending conclusion skeleton
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000108
:HYP: 00000000-0000-4000-8000-000000000104
:FROM: 00000000-0000-4000-8000-000000000105
:AUTHOR_ID: research-agent@1
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# The conclusion stays a placeholder until an actual EXP and an independent JUDGMENT exist.

* JUDGMENT Independent acceptance judgment
:PROPERTIES:
:ID: 00000000-0000-4000-8000-000000000109
:JUDGE_KIND: program
:JUDGE_ID: acceptance-verifier@1
:TARGET: 00000000-0000-4000-8000-000000000108
:EVIDENCE: 00000000-0000-4000-8000-000000000105
:SCOPE: synthetic-noisy-speech@<version>
:READERS: owner,research-agent
:END:
# JUDGE_ID must differ from the target AUTHOR_ID. Leave VERDICT absent while pending; pending is not a verdict and stays outside the drawer.
# Pending: this skeleton awaits an actual result; do not copy it as a completed conclusion.
`;

export interface ResearchTemplates {
  readonly files: readonly { readonly path: string; readonly content: string }[];
  readonly stage: ResearchStage;
  readonly next: string;
}

/**
 * Returns the Research template bundle only when the project explicitly
 * enables it. A disabled project receives undefined, so ordinary template,
 * status, instructions, next and Skill surfaces cannot load Research text.
 */
export function getResearchTemplates(input: {
  readonly enabled: boolean;
  readonly stage: ResearchStage;
}): ResearchTemplates | undefined {
  if (!input.enabled) {
    return undefined;
  }
  const guidance = researchStageGuidance(input.stage);
  return {
    files: [
      { path: 'tspec/research/domain.org', content: RESEARCH_DOMAIN_TEMPLATE },
      { path: 'tspec/research/audio-attention.org', content: AUDIO_ATTENTION_EXAMPLE },
    ],
    stage: guidance.stage,
    next: guidance.next,
  };
}
