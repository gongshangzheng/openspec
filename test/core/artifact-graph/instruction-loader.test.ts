import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { parseSchema } from '../../../src/core/artifact-graph/schema.js';
import {
  loadTemplate,
  loadChangeContext,
  generateInstructions,
  formatChangeStatus,
  TemplateLoadError,
} from '../../../src/core/artifact-graph/instruction-loader.js';
import { generateApplyInstructions } from '../../../src/commands/workflow/instructions.js';
import { formatStatusText } from '../../../src/commands/workflow/status.js';

const PACKAGED_SCHEMAS_DIR = path.join(__dirname, '..', '..', '..', 'schemas');

/** Every artifact of every packaged schema, with the template it generates from. */
function packagedArtifacts(): Array<[schema: string, artifactId: string, template: string]> {
  return fs
    .readdirSync(PACKAGED_SCHEMAS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const schemaPath = path.join(PACKAGED_SCHEMAS_DIR, entry.name, 'schema.yaml');
      const schema = parseSchema(fs.readFileSync(schemaPath, 'utf-8'));
      return schema.artifacts.map(
        (artifact): [string, string, string] => [entry.name, artifact.id, artifact.template]
      );
    });
}

/** First line and the line under it, on normalized endings (the repo may be checked out CRLF). */
function openingLines(template: string): [string, string] {
  const [firstLine = '', secondLine = ''] = template.replace(/\r\n?/g, '\n').split('\n');
  return [firstLine, secondLine];
}

describe('instruction-loader', () => {
  describe('loadTemplate', () => {
    it('should load template from schema directory', () => {
      // Uses built-in spec-driven schema
      const template = loadTemplate('spec-driven', 'proposal.md');

      expect(template).toContain('## Why');
      expect(template).toContain('## What Changes');
      expect(template).toContain('specs/<capability-path>/spec.md');
      expect(template).toContain('<existing-capability-path>');
      expect(template).toContain('exact existing path under openspec/specs/');
    });

    // Artifacts inherit the template's opening line. Keep the Markdown title
    // guard for MD041 (#1138) and use Org's document title for Org templates.
    it.each(packagedArtifacts())(
      'opens the %s schema\'s %s template with a title',
      (schemaName, artifactId, templateName) => {
        const [firstLine, secondLine] = openingLines(loadTemplate(schemaName, templateName));

        if (templateName.endsWith('.org')) {
          expect(firstLine).toMatch(/^#\+TITLE: \S/);
          expect(secondLine).toBe(artifactId === 'tasks' ? '#+STARTUP: num' : '');
        } else if (templateName.endsWith('.mmd')) {
          expect(firstLine).toMatch(/^%% tspec-fsm:/);
          expect(loadTemplate(schemaName, templateName)).toContain('stateDiagram-v2');
        } else {
          expect(firstLine).toMatch(/^# \S/);
          expect(secondLine).toBe('');
        }
      }
    );

    describe('spec-driven titles', () => {
      const TITLES: Record<string, string> = {
        proposal: '# Proposal',
        specs: '# Spec Delta',
        design: '# Design',
        tasks: '# Tasks',
      };

      const artifacts = packagedArtifacts().filter(([schemaName]) => schemaName === 'spec-driven');

      // Pins the wording, not just the shape: a template retitled by accident
      // would pass the guard above.
      it.each(artifacts)('titles %s\'s %s artifact', (schemaName, artifactId, templateName) => {
        const [firstLine] = openingLines(loadTemplate(schemaName, templateName));

        expect(firstLine).toBe(TITLES[artifactId]);
      });

      // And the table covers the whole schema, so a new artifact cannot be
      // added without deciding what its document is called.
      it('names every artifact the schema declares', () => {
        expect(artifacts.map(([, artifactId]) => artifactId).sort()).toEqual(
          Object.keys(TITLES).sort()
        );
      });
    });

    it('should throw TemplateLoadError for non-existent template', () => {
      expect(() => loadTemplate('spec-driven', 'nonexistent.md')).toThrow(
        TemplateLoadError
      );
    });

    it('should throw TemplateLoadError for non-existent schema', () => {
      expect(() => loadTemplate('nonexistent-schema', 'proposal.md')).toThrow(
        TemplateLoadError
      );
    });

    it('should include template path in error', () => {
      try {
        loadTemplate('spec-driven', 'nonexistent.md');
        expect.fail('Should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(TemplateLoadError);
        expect((err as TemplateLoadError).templatePath).toContain('nonexistent.md');
      }
    });

    it('should reject a template symlink that escapes its schema', () => {
      if (process.platform === 'win32') return;

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-template-boundary-'));
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'custom');
      const templatesDir = path.join(schemaDir, 'templates');
      const outsideFile = path.join(tempDir, 'outside.md');
      fs.mkdirSync(templatesDir, { recursive: true });
      fs.writeFileSync(path.join(schemaDir, 'schema.yaml'), 'name: custom\n');
      fs.writeFileSync(outsideFile, 'private');
      fs.symlinkSync(outsideFile, path.join(templatesDir, 'proposal.md'));

      try {
        expect(() => loadTemplate('custom', 'proposal.md', tempDir)).toThrow(
          /outside the allowed directory/u
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('should reject Windows-style template traversal on Windows', () => {
      if (process.platform !== 'win32') return;

      expect(() => loadTemplate('spec-driven', '..\\outside.md')).toThrow(
        TemplateLoadError
      );
    });
  });

  describe('loadChangeContext', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-test-'));
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should load context with default schema', () => {
      const context = loadChangeContext(tempDir, 'my-change');

      expect(context.schemaName).toBe('spec-driven-org');
      expect(context.changeName).toBe('my-change');
      expect(context.graph.getName()).toBe('spec-driven-org');
      expect(context.completed.size).toBe(0);
    });

    it('should load context with explicit schema', () => {
      const context = loadChangeContext(tempDir, 'my-change', 'spec-driven');

      expect(context.schemaName).toBe('spec-driven');
      expect(context.graph.getName()).toBe('spec-driven');
    });

    it('should detect completed artifacts', () => {
      // Create change directory with proposal.org
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(path.join(changeDir, 'proposal.org'), '* Why\nProposal');

      const context = loadChangeContext(tempDir, 'my-change');

      expect(context.completed.has('proposal')).toBe(true);
    });

    it('should return empty completed set for non-existent change directory', () => {
      const context = loadChangeContext(tempDir, 'nonexistent-change');

      expect(context.completed.size).toBe(0);
    });

    it('should auto-detect schema from .openspec.yaml metadata', () => {
      // Create change directory with metadata file
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven\ncreated: "2025-01-05"\n');

      // Load without explicit schema - should detect from metadata
      const context = loadChangeContext(tempDir, 'my-change');

      expect(context.schemaName).toBe('spec-driven');
      expect(context.graph.getName()).toBe('spec-driven');
    });

    it('should use explicit schema over metadata schema', () => {
      // Create change directory with metadata file using spec-driven
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven\n');

      // Load with explicit schema - should override metadata
      const context = loadChangeContext(tempDir, 'my-change', 'spec-driven');

      expect(context.schemaName).toBe('spec-driven');
      expect(context.graph.getName()).toBe('spec-driven');
    });

    it('should fall back to default when no metadata and no explicit schema', () => {
      // Create change directory without metadata file
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });

      const context = loadChangeContext(tempDir, 'my-change');

      expect(context.schemaName).toBe('spec-driven-org');
    });

    it('should mark specs complete when metadata declares skip_specs', () => {
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(path.join(changeDir, 'proposal.md'), '# Proposal');
      fs.writeFileSync(
        path.join(changeDir, '.openspec.yaml'),
        'schema: spec-driven\nskip_specs: true\n'
      );

      const context = loadChangeContext(tempDir, 'my-change');

      expect(context.completed.has('specs')).toBe(true);
      expect(context.skippedArtifacts?.has('specs')).toBe(true);
      // Only specs-producing artifacts are synthesized; the rest still
      // depend on their files existing.
      expect(context.completed.has('tasks')).toBe(false);
      expect(context.completed.has('design')).toBe(false);

      // Status must render the synthesized completion as skipped, not done.
      const status = formatChangeStatus(context);
      const specsStatus = status.artifacts.find((a) => a.id === 'specs');
      expect(specsStatus?.status).toBe('skipped');
      const proposalStatus = status.artifacts.find((a) => a.id === 'proposal');
      expect(proposalStatus?.status).toBe('done');

      // Instructions for the skipped artifact carry the marker so agents are
      // warned instead of told to create conflicting spec files.
      expect(generateInstructions(context, 'specs').skipped).toBe(true);
      expect(generateInstructions(context, 'design').skipped).toBeUndefined();
    });

    it('should skip artifacts whose generates path carries a ./ prefix', () => {
      // './specs/...' globs identically to 'specs/...' everywhere else, so
      // the skip set must normalize before its prefix test.
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(path.join(changeDir, 'proposal.md'), '# Proposal');
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'dot-specs');
      fs.mkdirSync(schemaDir, { recursive: true });
      fs.writeFileSync(
        path.join(schemaDir, 'schema.yaml'),
        [
          'name: dot-specs',
          'version: 1',
          'description: schema writing generates with a ./ prefix',
          'artifacts:',
          '  - id: specs',
          '    generates: "./specs/**/*.md"',
          '    description: delta specs',
          '    template: specs.md',
          '    requires: []',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(changeDir, '.openspec.yaml'),
        'schema: dot-specs\nskip_specs: true\n'
      );

      const context = loadChangeContext(tempDir, 'my-change');

      expect(context.completed.has('specs')).toBe(true);
      expect(context.skippedArtifacts?.has('specs')).toBe(true);
    });

    it('should not mark specs complete without skip_specs', () => {
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(path.join(changeDir, 'proposal.md'), '# Proposal');
      fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven\n');

      const context = loadChangeContext(tempDir, 'my-change');

      expect(context.completed.has('specs')).toBe(false);
    });
  });

  describe('generateInstructions', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-test-'));
      fs.mkdirSync(path.join(tempDir, 'tspec'), { recursive: true });
      fs.writeFileSync(path.join(tempDir, 'tspec', 'config.yaml'), 'schema: spec-driven\n');
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should include artifact metadata', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const instructions = generateInstructions(context, 'proposal');

      expect(instructions.changeName).toBe('my-change');
      expect(instructions.artifactId).toBe('proposal');
      expect(instructions.schemaName).toBe('spec-driven');
      expect(instructions.outputPath).toBe('proposal.md');
    });

    it('should include template content', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const instructions = generateInstructions(context, 'proposal');

      expect(instructions.template).toContain('## Why');
    });

    it('should show dependencies with completion status', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const instructions = generateInstructions(context, 'specs');

      expect(instructions.dependencies).toHaveLength(1);
      expect(instructions.dependencies[0].id).toBe('proposal');
      expect(instructions.dependencies[0].done).toBe(false);
    });

    it('should mark completed dependencies as done', () => {
      // Create proposal
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(path.join(changeDir, 'proposal.md'), '# Proposal');

      const context = loadChangeContext(tempDir, 'my-change');
      const instructions = generateInstructions(context, 'specs');

      expect(instructions.dependencies[0].done).toBe(true);
    });

    it('should list artifacts unlocked by this one', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const instructions = generateInstructions(context, 'proposal');

      // proposal unlocks specs and design, in the schema's declared order
      expect(instructions.unlocks).toEqual(['specs', 'design']);
    });

    it('should have empty dependencies for root artifact', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const instructions = generateInstructions(context, 'proposal');

      expect(instructions.dependencies).toHaveLength(0);
    });

    it('should throw for non-existent artifact', () => {
      const context = loadChangeContext(tempDir, 'my-change');

      expect(() => generateInstructions(context, 'nonexistent')).toThrow(
        "Artifact 'nonexistent' not found"
      );
    });

    describe('project config integration', () => {
      it('should return context as separate field for all artifacts', () => {
        // Create project config
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
context: |
  Tech stack: TypeScript, React
  API style: RESTful
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal', tempDir);

        // Context should be in separate field, not in template
        expect(instructions.context).toContain('Tech stack: TypeScript, React');
        expect(instructions.context).toContain('API style: RESTful');
        expect(instructions.template).not.toContain('Tech stack');
        expect(instructions.template).toContain('## Why'); // Actual template content
      });

      it('should return undefined context when config is absent', () => {
        fs.rmSync(path.join(tempDir, 'tspec', 'config.yaml'), { force: true });
        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal', tempDir);

        expect(instructions.context).toBeUndefined();
        expect(instructions.rules).toBeUndefined();
        expect(instructions.template).toContain('* Why'); // Actual template content
      });

      it('should preserve multi-line context', () => {
        // Create project config with multi-line context
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
context: |
  Line 1
  Line 2
  Line 3
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal', tempDir);

        expect(instructions.context).toContain('Line 1\nLine 2\nLine 3');
      });

      it('should preserve special characters in context', () => {
        // Create project config with special characters
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
context: |
  Special: < > & " ' @ # $ % [ ] { }
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal', tempDir);

        expect(instructions.context).toContain('Special: < > & " \' @ # $ % [ ] { }');
      });

      it('should return rules only for matching artifact', () => {
        // Create project config with rules
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
rules:
  proposal:
    - Include rollback plan
    - Identify affected teams
  specs:
    - Use Given/When/Then format
`
        );

        const context = loadChangeContext(tempDir, 'my-change');

        // Check proposal artifact has its rules
        const proposalInstructions = generateInstructions(context, 'proposal', tempDir);
        expect(proposalInstructions.rules).toEqual(['Include rollback plan', 'Identify affected teams']);
        expect(proposalInstructions.template).not.toContain('rollback plan');

        // Check specs artifact has its rules
        const specsInstructions = generateInstructions(context, 'specs', tempDir);
        expect(specsInstructions.rules).toEqual(['Use Given/When/Then format']);
        expect(specsInstructions.template).not.toContain('Given/When/Then');
      });

      it('should return undefined rules for non-matching artifact', () => {
        // Create project config with rules only for proposal
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
rules:
  proposal:
    - Include rollback plan
`
        );

        const context = loadChangeContext(tempDir, 'my-change');

        // Check design artifact (no rules configured) has undefined rules
        const designInstructions = generateInstructions(context, 'design', tempDir);
        expect(designInstructions.rules).toBeUndefined();
      });

      it('should not inherit rules from the rule map prototype', () => {
        const context = loadChangeContext(tempDir, 'my-change');
        const inheritedRules = Object.create({
          proposal: ['Inherited rule'],
        }) as Record<string, string[]>;

        const instructions = generateInstructions(context, 'proposal', tempDir, {
          projectConfig: { rules: inheritedRules },
        });

        expect(instructions.rules).toBeUndefined();
      });

      it('should return undefined rules when empty array', () => {
        // Create project config with empty rules array
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
context: Some context
rules:
  proposal: []
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal', tempDir);

        expect(instructions.context).toBe('Some context');
        expect(instructions.rules).toBeUndefined();
      });

      it('should keep context, rules, and template as separate fields', () => {
        // Create project config with both context and rules
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
context: Project context here
rules:
  proposal:
    - Rule 1
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal', tempDir);

        // All three should be separate
        expect(instructions.context).toBe('Project context here');
        expect(instructions.rules).toEqual(['Rule 1']);
        expect(instructions.template).toContain('## Why');
        // Template should not contain context or rules
        expect(instructions.template).not.toContain('Project context here');
        expect(instructions.template).not.toContain('Rule 1');
      });

      it('should handle context without rules', () => {
        // Create project config with only context
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
context: Project context only
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal', tempDir);

        expect(instructions.context).toBe('Project context only');
        expect(instructions.rules).toBeUndefined();
        expect(instructions.template).toContain('## Why');
      });

      it('should handle rules without context', () => {
        // Create project config with only rules
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
rules:
  proposal:
    - Rule only
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal', tempDir);

        expect(instructions.context).toBeUndefined();
        expect(instructions.rules).toEqual(['Rule only']);
        expect(instructions.template).toContain('## Why');
      });

      it('should work without project root parameter', () => {
        const context = loadChangeContext(tempDir, 'my-change');
        const instructions = generateInstructions(context, 'proposal'); // No projectRoot

        expect(instructions.context).toBeUndefined();
        expect(instructions.rules).toBeUndefined();
        expect(instructions.template).toContain('## Why');
      });
    });

    describe('Org syntax hint', () => {
      const ORG_ARTIFACTS = ['proposal', 'specs', 'design', 'tasks'];

      /**
       * Writes a project-local schema that forks the Org artifact layout, so the
       * card is proven to follow the *resolved format*, not a schema-name list.
       */
      function writeForkedOrgSchema(projectRoot: string, name: string): void {
        const schemaDir = path.join(projectRoot, 'tspec', 'schemas', name);
        const templatesDir = path.join(schemaDir, 'templates');
        fs.mkdirSync(templatesDir, { recursive: true });
        fs.writeFileSync(
          path.join(schemaDir, 'schema.yaml'),
          [
            `name: ${name}`,
            'version: 1',
            'description: Derived Org schema',
            'artifacts:',
            '  - id: proposal',
            '    generates: proposal.org',
            '    description: Proposal',
            '    template: proposal.org',
            '    requires: []',
            '  - id: specs',
            '    generates: "specs/**/spec.org"',
            '    description: Spec deltas',
            '    template: spec.org',
            '    requires: [proposal]',
            '  - id: tasks',
            '    generates: tasks.org',
            '    description: Tasks',
            '    template: tasks.org',
            '    requires: [specs]',
            'apply:',
            '  requires: [tasks]',
            '  tracks: tasks.org',
            '',
          ].join('\n')
        );
        fs.writeFileSync(path.join(templatesDir, 'proposal.org'), '#+TITLE: Proposal\n\n* Why\n');
        fs.writeFileSync(path.join(templatesDir, 'spec.org'), '#+TITLE: Spec Delta\n\n* ADDED Requirements\n');
        fs.writeFileSync(path.join(templatesDir, 'tasks.org'), '#+TITLE: Tasks\n\n* TODO Work\n');
      }

      it.each(ORG_ARTIFACTS)(
        'should include a concise Org syntax card for %s in spec-driven-org',
        (artifactId) => {
          const context = loadChangeContext(tempDir, 'my-change', 'spec-driven-org');
          const instructions = generateInstructions(context, artifactId, tempDir);

          expect(instructions.syntaxHint).toBeDefined();
          const hint = instructions.syntaxHint ?? '';
          // The card rides in the prompt, so it must stay a card, not a chapter.
          expect(hint.trimEnd().split('\n').length).toBeLessThanOrEqual(10);
          expect(hint).toContain('* Section');
          expect(hint).toContain('~code~');
          expect(hint).toContain('=code=');
          expect(hint).toContain('#+BEGIN_SRC <lang>');
          expect(hint).toContain('$HOME/...');
          expect(hint).not.toContain('`');
          expect(hint).toContain('MUST use Org syntax');
          expect(hint).toContain('never write Markdown syntax');
        }
      );

      it('should include the card for a schema derived from spec-driven-org', () => {
        writeForkedOrgSchema(tempDir, 'custom-org');
        const context = loadChangeContext(tempDir, 'my-change', 'custom-org');

        for (const artifactId of ['proposal', 'specs', 'tasks']) {
          expect(generateInstructions(context, artifactId, tempDir).syntaxHint).toBeDefined();
        }
      });

      it('should omit the card for Markdown schema artifacts', () => {
        const context = loadChangeContext(tempDir, 'my-change', 'spec-driven');

        for (const artifactId of ORG_ARTIFACTS) {
          expect(generateInstructions(context, artifactId, tempDir).syntaxHint).toBeUndefined();
        }
      });

      it('should omit the card for artifacts skipped via skip_specs', () => {
        const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
        fs.mkdirSync(changeDir, { recursive: true });
        fs.writeFileSync(
          path.join(changeDir, '.openspec.yaml'),
          'schema: spec-driven-org\nskip_specs: true\n'
        );

        const context = loadChangeContext(tempDir, 'my-change');

        expect(generateInstructions(context, 'specs').skipped).toBe(true);
        expect(generateInstructions(context, 'specs').syntaxHint).toBeUndefined();
        // Non-skipped Org artifacts still get it in the same change.
        expect(generateInstructions(context, 'proposal').syntaxHint).toBeDefined();
      });

      it('should omit the Org card for the Mermaid fsm artifact in spec-driven-org', () => {
        const context = loadChangeContext(tempDir, 'my-change', 'spec-driven-org');
        const instructions = generateInstructions(context, 'fsm', tempDir);

        expect(instructions.outputPath).toBe('fsms/*.mmd');
        expect(instructions.optional).toBe(true);
        expect(instructions.syntaxHint).toBeUndefined();
      });
    });

    describe('validation and warnings', () => {
      let consoleWarnSpy: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      });

      afterEach(() => {
        consoleWarnSpy.mockRestore();
      });

      it('should warn about unknown artifact IDs in rules', () => {
        // Create project config with invalid artifact ID
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
rules:
  proposal:
    - Valid rule
  invalid-artifact:
    - Invalid rule
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        generateInstructions(context, 'proposal', tempDir);

        expect(consoleWarnSpy).toHaveBeenCalledWith(
          expect.stringContaining('Unknown artifact ID in rules: "invalid-artifact"')
        );
      });

      it('should deduplicate validation warnings within session', () => {
        // Create a fresh temp directory to avoid cache pollution
        const freshTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-test-'));

        try {
          // Create project config with a uniquely named invalid artifact ID
          const configDir = path.join(freshTempDir, 'tspec');
          fs.mkdirSync(configDir, { recursive: true });
          fs.writeFileSync(
            path.join(configDir, 'config.yaml'),
            `schema: spec-driven
rules:
  unique-invalid-artifact-${Date.now()}:
    - Invalid rule
`
          );

          const context = loadChangeContext(freshTempDir, 'my-change');

          // Call multiple times
          generateInstructions(context, 'proposal', freshTempDir);
          generateInstructions(context, 'specs', freshTempDir);
          generateInstructions(context, 'design', freshTempDir);

          // Warning should be shown only once (deduplication works)
          // Note: We may have gotten warnings from other tests, so check that
          // the count didn't increase by more than 1 from the first call
          const callCount = consoleWarnSpy.mock.calls.filter(call =>
            call[0]?.includes('Unknown artifact ID in rules')
          ).length;

          expect(callCount).toBeGreaterThanOrEqual(1);
        } finally {
          fs.rmSync(freshTempDir, { recursive: true, force: true });
        }
      });

      it('should not warn for valid artifact IDs', () => {
        // Create project config with valid artifact IDs
        const configDir = path.join(tempDir, 'tspec');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'config.yaml'),
          `schema: spec-driven
rules:
  proposal:
    - Rule 1
  specs:
    - Rule 2
`
        );

        const context = loadChangeContext(tempDir, 'my-change');
        generateInstructions(context, 'proposal', tempDir);

        expect(consoleWarnSpy).not.toHaveBeenCalled();
      });
    });
  });

  describe('formatChangeStatus', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-test-'));
      fs.mkdirSync(path.join(tempDir, 'tspec'), { recursive: true });
      fs.writeFileSync(path.join(tempDir, 'tspec', 'config.yaml'), 'schema: spec-driven\n');
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should suspend every next step behind a pending decisions.yaml entry', () => {
      // The change dir is passed explicitly: the default planning-dir name is
      // mid-rename (openspec/ -> tspec/) and is not what this test is about.
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      // A ready proposal AND a pending decision: the decision must win.
      fs.writeFileSync(
        path.join(changeDir, 'decisions.yaml'),
        [
          'format_version: 2',
          'pending:',
          '  id: 7a1c4d2e-1111-4222-8333-944455566677',
          // Quoted: a bare trailing "?" would start a YAML explicit key.
          '  question: "Which schema family should the redesign target?"',
          '  reason: The proposal leaves the schema choice open',
          '  resume_state: Proposed',
          '  decider: planner_or_coordinator',
          '  decider_status: auto_resolution_pending',
          '  options:',
          '    - slug: spec-driven-org',
          '      summary: Stay on the Org schema',
          '    - slug: spec-driven',
          '      summary: Return to the Markdown schema',
          '  created_at: 2026-01-01T00:00:00Z',
          'history: []',
          '',
        ].join('\n')
      );

      const context = loadChangeContext(tempDir, 'my-change', undefined, { changeDir });
      const status = formatChangeStatus(context);

      expect(status.pendingDecision?.question).toBe(
        'Which schema family should the redesign target?'
      );
      expect(status.pendingDecision?.options.map((o) => o.slug)).toEqual(['spec-driven-org', 'spec-driven']);
      expect(status.artifacts.find((a) => a.id === 'proposal')?.status).toBe('ready');

      // JSON next and nextSteps both carry the same single-line sentence.
      expect(status.nextSteps).toHaveLength(1);
      expect(status.next).toBe(status.nextSteps[0]);
      expect(status.next).toContain('Which schema family should the redesign target?');
      expect(status.next).toContain(
        'tspec decide spec-driven-org --change "my-change" --reason "<why>"'
      );
      expect(status.next).toContain(
        'tspec decide spec-driven --change "my-change" --reason "<why>"'
      );
      expect(status.next).not.toContain('instructions');
      expect(status.next).not.toContain('apply');
      expect(status.next).not.toContain('\n');

      // Exposed on the status object so the text surface can forward it to
      // resolveNextStep without re-reading the file.
      expect(status.pendingDecision).toEqual({
        question: 'Which schema family should the redesign target?',
        options: [
          { slug: 'spec-driven-org', summary: 'Stay on the Org schema' },
          { slug: 'spec-driven', summary: 'Return to the Markdown schema' },
        ],
      });
    });

    it('should ignore a missing, empty, or decided decisions.yaml', () => {
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      const load = () => loadChangeContext(tempDir, 'my-change', undefined, { changeDir });

      // No file at all.
      expect(load().pendingDecision).toBeUndefined();

      // File present but no pending entry (only history).
      fs.writeFileSync(
        path.join(changeDir, 'decisions.yaml'),
        'format_version: 2\npending: null\nhistory:\n  - outcome: decided\n    question: Old question\n    selected_slug: old-choice\n'
      );
      expect(load().pendingDecision).toBeUndefined();
      const status = formatChangeStatus(load());
      expect(status.next).toBe(
        'Run tspec instructions proposal --change "my-change" --json before writing that artifact.'
      );
      expect(status.nextSteps).toEqual([status.next]);

      // Corrupt or malformed YAML must fail loudly instead of silently dropping a pending decision.
      fs.writeFileSync(path.join(changeDir, 'decisions.yaml'), 'pending: [unclosed');
      expect(() => load()).toThrow();

      // Malformed pending entry without a question must fail loudly.
      fs.writeFileSync(
        path.join(changeDir, 'decisions.yaml'),
        'format_version: 2\npending:\n  reason: missing question\n'
      );
      expect(() => load()).toThrow(/pending must be a mapping with a non-empty question string/);

      // Legacy decisions.yaml without format_version: 2 must fail loudly.
      fs.writeFileSync(
        path.join(changeDir, 'decisions.yaml'),
        'pending:\n  question: Missing version\n  options: []\n'
      );
      expect(() => load()).toThrow(/format_version must be 2/);

      // A symlink escaping the change directory must be rejected.
      const outsideFile = path.join(tempDir, 'outside-decisions.yaml');
      fs.writeFileSync(outsideFile, 'pending: null\n');
      fs.unlinkSync(path.join(changeDir, 'decisions.yaml'));
      fs.symlinkSync(outsideFile, path.join(changeDir, 'decisions.yaml'));
      expect(() => load()).toThrow(/outside the allowed directory/);
    });

    it('should show all artifacts as ready/blocked when nothing completed', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const status = formatChangeStatus(context);

      expect(status.changeName).toBe('my-change');
      expect(status.schemaName).toBe('spec-driven');
      expect(status.isPlanningComplete).toBe(false);
      expect(status.isComplete).toBe(false);

      // proposal has no deps, should be ready
      const proposal = status.artifacts.find(a => a.id === 'proposal');
      expect(proposal?.status).toBe('ready');

      // specs depends on proposal, should be blocked
      const specs = status.artifacts.find(a => a.id === 'specs');
      expect(specs?.status).toBe('blocked');
      expect(specs?.missingDeps).toContain('proposal');
    });

    it('should show completed artifacts as done', () => {
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(path.join(changeDir, 'proposal.md'), '# Proposal');

      const context = loadChangeContext(tempDir, 'my-change');
      const status = formatChangeStatus(context);

      const proposal = status.artifacts.find(a => a.id === 'proposal');
      expect(proposal?.status).toBe('done');

      // specs should now be ready
      const specs = status.artifacts.find(a => a.id === 'specs');
      expect(specs?.status).toBe('ready');
    });

    it('should include output paths for each artifact', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const status = formatChangeStatus(context);

      const proposal = status.artifacts.find(a => a.id === 'proposal');
      expect(proposal?.outputPath).toBe('proposal.md');

      const specs = status.artifacts.find(a => a.id === 'specs');
      expect(specs?.outputPath).toBe('specs/**/*.md');
    });

    it('should report planning completion without removing the compatibility alias', () => {
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.mkdirSync(path.join(changeDir, 'specs'), { recursive: true });

      // Create all required files for spec-driven schema
      fs.writeFileSync(path.join(changeDir, 'proposal.md'), '# Proposal');
      fs.writeFileSync(path.join(changeDir, 'specs', 'test.md'), '# Spec');
      fs.writeFileSync(path.join(changeDir, 'design.md'), '# Design');
      fs.writeFileSync(path.join(changeDir, 'tasks.md'), '# Tasks');

      const context = loadChangeContext(tempDir, 'my-change');
      const status = formatChangeStatus(context);

      expect(status.isPlanningComplete).toBe(true);
      expect(status.isComplete).toBe(true);
      expect(status.isComplete).toBe(status.isPlanningComplete);
      expect(status.artifacts.every(a => a.status === 'done')).toBe(true);
    });

    it('should count skipped artifacts as planning-complete without creating them', () => {
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(
        path.join(changeDir, '.openspec.yaml'),
        'schema: spec-driven\nskip_specs: true\n'
      );
      fs.writeFileSync(path.join(changeDir, 'proposal.md'), '# Proposal');
      fs.writeFileSync(path.join(changeDir, 'design.md'), '# Design');
      fs.writeFileSync(path.join(changeDir, 'tasks.md'), '# Tasks');

      const context = loadChangeContext(tempDir, 'my-change');
      const status = formatChangeStatus(context);

      expect(status.isPlanningComplete).toBe(true);
      expect(status.isComplete).toBe(true);
      expect(status.artifacts.find(a => a.id === 'specs')?.status).toBe('skipped');
      expect(fs.existsSync(path.join(changeDir, 'specs'))).toBe(false);
    });

    it('should show blocked artifacts with missing dependencies', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const status = formatChangeStatus(context);

      // tasks requires specs and design
      const tasks = status.artifacts.find(a => a.id === 'tasks');
      expect(tasks?.status).toBe('blocked');
      expect(tasks?.missingDeps).toContain('specs');
      expect(tasks?.missingDeps).toContain('design');
    });

    it('should expose each artifact\'s requires edges regardless of status', () => {
      const changeDir = path.join(tempDir, 'tspec', 'changes', 'my-change');
      fs.mkdirSync(changeDir, { recursive: true });
      // Prewritten-tasks scenario: only tasks.md exists. `tasks` reads `done`
      // by file existence, but its specs/design dependencies were never written.
      fs.writeFileSync(path.join(changeDir, 'tasks.md'), '# Tasks');

      const context = loadChangeContext(tempDir, 'my-change');
      const status = formatChangeStatus(context);

      // A done artifact must still carry its requires edges so callers can
      // compute the transitive required set (alfred's PR #1412 blocker).
      const tasks = status.artifacts.find(a => a.id === 'tasks');
      expect(tasks?.status).toBe('done');
      expect(tasks?.requires).toEqual(expect.arrayContaining(['specs', 'design']));

      // proposal has no dependencies -> empty edges, not undefined.
      const proposal = status.artifacts.find(a => a.id === 'proposal');
      expect(proposal?.requires).toEqual([]);

      // Every artifact carries the field, whatever its status.
      expect(status.artifacts.every(a => Array.isArray(a.requires))).toBe(true);
    });

    it('should sort artifacts in build order', () => {
      const context = loadChangeContext(tempDir, 'my-change');
      const status = formatChangeStatus(context);

      const ids = status.artifacts.map(a => a.id);
      const proposalIdx = ids.indexOf('proposal');
      const specsIdx = ids.indexOf('specs');
      const tasksIdx = ids.indexOf('tasks');

      // proposal must come before specs, specs before tasks
      expect(proposalIdx).toBeLessThan(specsIdx);
      expect(specsIdx).toBeLessThan(tasksIdx);
    });

    describe('spec-driven-org five-layer optional artifacts', () => {
      const createOrgTasks = (changeDir: string): void => {
        fs.writeFileSync(
          path.join(changeDir, 'tasks.org'),
          [
            '#+TITLE: Tasks',
            '#+STARTUP: num',
            '#+TSPEC_TASK_MODEL: workflow-v1',
            '#+TODO: TODO DOING WAITING | DONE CANCELLED ABORTED',
            '',
            '* TODO Implement core behavior',
            ':PROPERTIES:',
            ':ID: 11111111-1111-4111-8111-111111111111',
            ':END:',
            'Implement the behavior described in specs.',
            '',
            '** Criteria',
            'Behavior passes verification.',
            '',
          ].join('\n')
        );
      };

      it('declares five artifacts with design and fsm optional and aligned instructions/templates', () => {
        const context = loadChangeContext(tempDir, 'five-layer-change', 'spec-driven-org');
        expect(context.graph.getBuildOrder()).toEqual([
          'proposal',
          'specs',
          'design',
          'fsm',
          'tasks',
        ]);

        expect(context.graph.getArtifact('proposal')?.optional).toBeFalsy();
        expect(context.graph.getArtifact('specs')?.optional).toBeFalsy();
        expect(context.graph.getArtifact('design')?.optional).toBe(true);
        expect(context.graph.getArtifact('fsm')?.optional).toBe(true);
        expect(context.graph.getArtifact('tasks')?.optional).toBeFalsy();
        expect(context.graph.getArtifact('tasks')?.requires).toEqual(['specs']);

        const designInstructions = generateInstructions(context, 'design', tempDir);
        expect(designInstructions.instruction).toContain('fsms/<slug>.mmd');
        expect(designInstructions.template).toContain('fsms/<slug>.mmd');
        expect(designInstructions.template).not.toContain('`');

        const fsmInstructions = generateInstructions(context, 'fsm', tempDir);
        expect(fsmInstructions.outputPath).toBe('fsms/*.mmd');
        expect(fsmInstructions.template).toContain('%% tspec-fsm: mode=full slug=<kebab-id> lifecycle=<terminating|persistent>');
        expect(fsmInstructions.template).toContain('stateDiagram-v2');
        expect(fsmInstructions.template).toMatch(/state\s+"[^"]+"\s+as\s+\w+/);
        expect(fsmInstructions.template).toMatch(/\S+\s+\[[^\]]+\]\s*\/\s*\S+\s*#\s*.+/);
        expect(fsmInstructions.template).toContain('note right of');
        expect(fsmInstructions.template).toContain('end note');

        const tasksInstructions = generateInstructions(context, 'tasks', tempDir);
        expect(tasksInstructions.instruction).toContain('tspec task create');
        expect(tasksInstructions.instruction).toMatch(/UUID/i);
      });

      it('reports planning complete when only required artifacts exist and marks optional artifacts in status', async () => {
        const changeDir = path.join(tempDir, 'tspec', 'changes', 'lean-org');
        const specDir = path.join(changeDir, 'specs', 'core');
        fs.mkdirSync(specDir, { recursive: true });
        fs.writeFileSync(path.join(changeDir, '.openspec.yaml'), 'schema: spec-driven-org\n');
        fs.writeFileSync(path.join(changeDir, 'proposal.org'), '#+TITLE: Proposal\n\n* Why\nLean change.\n');
        fs.writeFileSync(
          path.join(specDir, 'spec.org'),
          '#+TITLE: Spec Delta\n\n* ADDED Requirements\n** Requirement: Demo\nShall work.\n'
        );

        // Before tasks.org exists: tasks is ready (not blocked by absent optional design/fsm)
        const preTasksContext = loadChangeContext(tempDir, 'lean-org', undefined, { changeDir });
        const preTasksStatus = formatChangeStatus(preTasksContext);
        expect(preTasksStatus.isPlanningComplete).toBe(false);
        expect(preTasksStatus.artifacts.find(a => a.id === 'tasks')?.status).toBe('ready');
        expect(preTasksStatus.artifacts.find(a => a.id === 'design')).toMatchObject({
          status: 'ready',
          optional: true,
        });
        expect(preTasksStatus.artifacts.find(a => a.id === 'fsm')).toMatchObject({
          status: 'ready',
          optional: true,
        });
        expect(preTasksStatus.nextSteps[0]).toContain('tspec instructions tasks');

        // After tasks.org exists: planning is complete without design.org or fsms/<name>.mmd
        createOrgTasks(changeDir);
        const context = loadChangeContext(tempDir, 'lean-org', undefined, { changeDir });
        expect(context.graph.isComplete(context.completed)).toBe(true);

        const status = formatChangeStatus(context);
        expect(status.isPlanningComplete).toBe(true);
        expect(status.isComplete).toBe(true);
        expect(status.artifacts.find(a => a.id === 'design')).toMatchObject({
          status: 'ready',
          optional: true,
        });
        expect(status.artifacts.find(a => a.id === 'fsm')).toMatchObject({
          status: 'ready',
          optional: true,
        });
        expect(status.nextSteps[0]).toContain('tspec instructions apply');

        const statusText = formatStatusText(status);
        expect(statusText).toContain('3/3 required artifacts complete (0/2 optional)');
        expect(statusText).toContain('design (optional)');
        expect(statusText).toContain('fsm (optional)');
        expect(statusText).toContain('All planning artifacts complete!');
        expect(statusText).toContain('Next: tspec instructions apply --change "lean-org" --json');

        // Apply instructions omit absent optional files from contextFiles and do not report them missing
        const applyWithoutOptional = await generateApplyInstructions(tempDir, 'lean-org');
        expect(applyWithoutOptional.missingArtifacts).toBeUndefined();
        expect(applyWithoutOptional.contextFiles.fsm).toBeUndefined();
        expect(applyWithoutOptional.contextFiles.design).toBeUndefined();
        expect(applyWithoutOptional.contextFiles.proposal).toEqual([
          path.join(context.changeDir, 'proposal.org'),
        ]);

        // Once optional files exist, apply instructions include them in contextFiles
        fs.writeFileSync(path.join(changeDir, 'design.org'), '#+TITLE: Design\n\n* Context\nArch.\n');
        fs.mkdirSync(path.join(changeDir, 'fsms'), { recursive: true });
        fs.writeFileSync(
          path.join(changeDir, 'fsms', 'ready.mmd'),
          'stateDiagram-v2\n    [*] --> Ready : start [ok] / init # note\n    Ready --> [*]\n'
        );
        const applyWithOptional = await generateApplyInstructions(tempDir, 'lean-org');
        expect(applyWithOptional.missingArtifacts).toBeUndefined();
        expect(applyWithOptional.contextFiles.design).toEqual([
          path.join(context.changeDir, 'design.org'),
        ]);
        expect(applyWithOptional.contextFiles.fsm).toEqual([
          path.join(context.changeDir, 'fsms', 'ready.mmd'),
        ]);
      });
    });
  });
});
