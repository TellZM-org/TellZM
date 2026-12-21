# @axon/page-doc

Tiptap version: 2.27.2 (every `@tiptap/*` package in this repo is on the 2.27.2 line; do not move to Tiptap 3).
Yjs-to-ProseMirror binding: `y-prosemirror` (declared as the peer of `@tiptap/extension-collaboration@2.27.2` and `@tiptap/extension-collaboration-cursor@2.27.2`, range `^1.2.11`; installed 1.3.7).

"The binding" in the plan and spec means `y-prosemirror`.

Shared, pure page-document code used by both `apps/api` and `apps/web`: the editor schema, and the conversion between page block rows and one Tiptap document. Built by `tsc` to `dist/` (ESM, NodeNext); relative imports end in `.js`.

- Build: `npm run build --workspace=packages/page-doc`
- Test: `npx vitest run --root packages/page-doc`
