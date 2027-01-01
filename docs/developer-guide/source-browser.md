# Source browser (`/code`)

`/code` is a read-only, GitHub-style browser for the public source tree. It is
served by the core app at `/code` and `/code/<path>` with a file tree, file
finder, syntax highlighting, line numbers and copy-to-clipboard — no fork,
star or other sharing controls. The page header shows the snapshot version and
a Download menu that embeds the `/downloads` page in a dropdown frame.
`/downloads?embed=1` renders the same release list in the source browser's
compact palette without the documentation header, navigation rail or footer, so
the source, macOS and Windows downloads always match the published release
listings shown on that page. A subtle GitHub favicon (served from Google's
favicon cache) beside it links to
[the repository](https://github.com/PracticeTI/practice-manager) with the
tooltip “View on Github”.

Loading `/code` defaults to `README.md`, rendered in the viewing pane. Markdown
files (`.md` / `.mdx`) open in a rendered Preview by default and show a
Preview / Code selector in place of the Copy button; `?view=code` shows the
highlighted source instead. Relative links between repository files resolve to
other `/code/...` pages, and relative images resolve through the snapshot asset
route described below.

## How it works

The production server does not carry a repository checkout (and `.git` is
excluded from the Docker build context), so the page reads a snapshot generated
at build time:

1. `predev` and `prebuild` run
   `apps/core/scripts/generate-code-snapshot.mjs`.
2. The script writes `apps/core/.code-snapshot/manifest.json` and copies the
   allowed source files under `apps/core/.code-snapshot/files/`. The directory
   is gitignored; run `npm run code:snapshot --workspace @practice-manager/core`
   to regenerate it by hand.
3. `apps/core/next.config.js` adds the
   snapshot to the trace for both `/code` and `/code-assets`
   (`outputFileTracingIncludes`), so it is present in Vercel serverless
   functions and the standalone Docker output.
4. [`apps/core/src/app/code/[[...path]]/page.jsx`](../../apps/core/src/app/code/[[...path]]/page.jsx)
   reads the manifest and renders directory listings, markdown previews or
   highlighted files (`shiki`, fine-grained server bundle). Invalid or unknown
   paths return 404.
5. Markdown preview images are served by
   [`apps/core/src/app/code-assets/[...path]/route.js`](../../apps/core/src/app/code-assets/[...path]/route.js)
   from the manifest's `assets` list (raster images only, 2 MB limit). Assets
   are not listed in the file tree and cannot be requested through `/code`.

## What is included

`apps/core/src/lib/codeSnapshot.js`
owns the allowlist. Text/code files from the public source roots are included
(max 512 KB per file), plus raster markdown images (PNG/JPEG/GIF/WebP, max 2 MB,
SVG excluded). At the repository root only `README.md`, `LICENSE` and
`package.json` are included; other root-level files are omitted. Excluded:

- Everything owned by the private overlay — paths listed in
  `apps/core/.private-overlay.json` plus the generated bridge modules and
  `apps/core/src/private/`.
- Environment files other than `.env.example`, other binaries/images,
  lockfiles, `apps/core/public/`, `apps/core/content/` and third-party assets.

When a git checkout is available the candidate list comes from `git ls-files`
(including untracked, non-ignored files) so overlay files excluded through
`.git/info/exclude` never enter the snapshot. Without `.git` (Docker builds) the
generator falls back to an allowlisted directory walk and still applies the
overlay manifest exclusions.

Requested paths are validated segment-by-segment and must exist in the manifest
before any file is read; `resolveSnapshotFilePath` additionally refuses paths
that escape `.code-snapshot/files/`.
