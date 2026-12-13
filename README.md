# norsa-web

Deployment mirror of the Norsa site for [Vercel](https://vercel.com), synced
from the Codeberg repository. **Do not edit files here by hand** — this
folder is generated output (this README is the one exception; the sync
script preserves it).

## How it gets here

From the Norsa project root (or anywhere):

```bash
bash site/deploy-vercel.sh
```

That rebuilds the site with `ns build --vercel`, copies the result into
this folder, commits, and pushes to this GitHub repository. Vercel then
deploys every push automatically via its GitHub integration.

Source of truth: <https://codeberg.org/sadikahasan6/Norsa> — this repository
is only a deploy mirror so Vercel's GitHub integration can be used.

## Vercel project settings

When importing this repository on Vercel (New Project → Import), use:

- **Framework Preset:** Other
- **Build Command:** *(empty — the output is prebuilt and committed)*
- **Install Command:** *(empty)*
- **Output Directory:** `.` (project root; `server.ts` is the serverless
  function that runs the bundled `norsa-server` binary)
- **Environment Variables:** copy the *values* from the project's `.env`
  (none are committed here — `.env*` is gitignored). The site runs without
  them too; database-backed features need `DB_*` set.

The runtime is Node.js: `server.ts` spawns the bundled linux-musl
`norsa-server` binary with `dist/`, `src/`, and `public/` alongside it,
exactly as a local `vercel --cwd .` deploy of `ns build --vercel` output
would.
