# Multi-root workspaces

Forge works with one folder or many. Opening several local folders does not require a separate sidebar or task.

## Addressing files

With one folder, paths stay workspace-relative: `src/index.ts`.

With two or more folders, every file tool requires the folder name first: `web/src/index.ts`, `api/src/server.ts`. The folder names are the ones shown in the composer, and VS Code's folder display names are used. Bare paths are rejected while several folders are open, because guessing the root could edit the wrong repository. `.` still means the selected folder's root.

The folder selector in the composer chooses where `execute_command` runs (`execute_command` also accepts an explicit `folder` parameter). It does not restrict file tools: the model can read or edit any open folder using the qualified form.

## Workspace rules

- Every folder must be local and trusted. Mixed local/remote workspaces are refused rather than silently running on a subset.
- Each folder must be separate from Forge's private extension storage.
- Traversal, symbolic links, junctions, and protected credential files are rejected inside every folder, using the same rules as single-root workspaces.

## Diffs, checkpoints, and history

A diff opens for the edited file with a `folder/path` title. Checkpoints record the owning folder, so restoring an edit in a secondary folder works from the shared history. History is shared for the current set of folders; changing the folder set starts a separate history scope, just as a different single folder would.

## Limits

- Folder display names are deduplicated when two folders share a basename.
- At most 32 folders are scanned for automatic workspace context.
- Automatic context lists each folder separately (`Workspace tree (name)`), and `@file:` / `@folder:` mentions accept the qualified form.
