# AGENTS.md

Instructions for coding agents working in this repo. It is the example code for the fullstack.school
article "Fastify or Express? What a port changes while tests stay green" (https://fullstack.school/fastify-vs-express/).

- Node 24.7 or later runs the TypeScript in `src/` and `test/` directly: no build step. Imports use the
  `.ts` extension, and only type syntax Node can strip is allowed (`erasableSyntaxOnly`).
- `npm run check` runs the type check, Biome and the tests. Run it before you finish.
- The README is checked in CI against the fullstack.school README standard
  (https://github.com/fullstack-school/example-kit). Code blocks marked `<!-- include: file#region -->` are
  copied from the `#region` markers in the source: change the source, then run
  `npx --yes -p github:fullstack-school/example-kit check-readme --fix`.
- `apps/express` and `ports/` are what Claude Code wrote. Don't fix or format them: the measurements depend on them.
