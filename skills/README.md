# OpenSpec skills for skills.sh

Install the OpenSpec workflow skills into any [skills.sh](https://skills.sh)-compatible agent:

```bash
npx skills add Fission-AI/OpenSpec
```

Each `tspec/SKILL.md` here is the single minimal skill `tspec init` writes into a
project. The skill drives the `tspec` CLI, so for the full setup (CLI +
`tspec/` project scaffolding) run:

```bash
npx tspec@latest init
```

> These files are generated from the skill templates — do not edit by hand. Run
> `pnpm build && pnpm generate:skills` after changing a template;
> `skillssh-parity.test.ts` fails if they drift.
