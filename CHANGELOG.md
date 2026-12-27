# Changelog

## 2.0.2

- **Perf (extension/index):** `searchWorkspaceSymbols` no longer rescans the full workspace on every query; scans are reused within a short TTL (30s) while watcher/warmup keep the index fresh.
- **Walker ignores:** `collectSourceFiles` now respects root `.fcfmtignore` and (best-effort) `.gitignore` in addition to always skipping dotdirs/`node_modules`; optional `respectIgnore:false` for callers that need raw walk.
- **Quality/flow:** added `tests/service-files.test.mjs`, `test:fixtures`/`verify` scripts; removed double-stat in walker. Full suite: 405 pass (incl. PVZ corpus).

## 2.0.1

- **Extension correctness**: fixed `config-bridge` cache key so changed VSCode setting values (same key count) no longer return a stale resolved config; added regression test.
- **Service dedupe**: extracted shared Craftland discovery helpers (`src/service/discovery.mjs`) used by both the fs-host and extension host (stdlib/CorePath/editorGen resolution) to prevent drift.
- **Extension perf/behavior**: gate background workspace warmup to folders that look like FC/Craftland workspaces (`fcconfig.json` / `.fcfmt.json` / `Assets`); named persist/yield constants.
- **Tests (extensible)**: added directory-based fixture harness (`tests/fixtures/{format,parse,lint}/<case>/`, `tests/fixtures.test.mjs`) so new cases are added by dropping files; seeded initial fixtures. Full suite: 403 pass (includes PVZ corpus).

## 2.0.0

Clean-room rewrite of the formatter core (the v1 tree was deleted at cutover; there is now exactly one runtime tree under `src/`). Published contracts are unchanged: CLI flags and modes, the `.fcfmt.json` format and its precedence, VSCode settings/command IDs, and the `fclint` baseline format all keep working. Requires Node >= 20.

- **Grammar baseline 1.12.0** (126 parser rules, pinned in `grammar/baseline.json`): `switch`/`case`/`default` statements and default parameter values (`= basicLit`) are now parsed, formatted and indexed. The grammar-parity matrix passes 52/52 against the stock 1.12.0 parser oracle.
- **New pure core packages** (`src/`): `lex` (lossless lexer), `syntax` (typed AST + strict/tolerant recursive-descent parser), `resolve` (one shared scope/import/foundational graph for lint, symbols, completion and graphify), `format` (Doc-IR printer with self-check reparse + token identity), `config` (one `OPTIONS` registry generating CLI flags, JSON schema, VSCode settings and the reference page), `symbols` (incremental `WorkspaceIndex` with persisted snapshots; Ctrl+T, completion, definition, signature help, folding and links as DTO APIs with `AbortSignal` cancellation), `lint` (15 rules on the resolve graph; Tier A rules carry stock diagnostic codes in the generated registry), `graphify`, and a `service/` IO layer behind thin CLI and VSCode adapters.
- **Parser oracle contracts**: isolated-close/trailing-comma rules per group kind (bare calls/collections vs value calls/grouping/indexes/type arguments/signatures), leading-continuation rejection, statement-start restrictions, decorator shape + per-target placement, exact generic arity (`List`/`Map`/`entity`), strict `LocString{key, {args}}` argument shape, and per-item operator validation inside delimited groups.
- **Formatting**: flat-safe collection alignment (`ifBreak` padding), declaration name/type/value column alignment split on blank lines, commented-collection row/footer layout, EOL-preserve by majority vote, and verbatim protection for multiline literals and preserve-mode groups.
- **Extension overhaul**: the host is split into modules (config bridge, diagnostics, commands, providers, edits); VSCode settings are generated from `OPTIONS` (fixing drift such as the missing `preserve` enum value); workspace-symbol cancellation bridges to a real `AbortSignal`; the index restores from a persisted snapshot on activation and reindexes debounced on external file changes; status bar + output channel surface index state. Display labels dropped the internal "v5" name (command/setting IDs unchanged).
- **Verification**: 395 tests green including the 324-file PVZ corpus (parse + format idempotence + index), oracle parity suites, and real VS Code extension-host runs (dev and installed-VSIX modes). Generated artifacts (`schema.json`, config types/reference, lexicon, lint registry, extension settings) are byte-checked in the suite.

## 1.5.0

- **Linter & Static Analysis Accuracy**:
  - `no-unused-imports`: Resolves Free Fire Craftland engine standard libraries (`CorePath` via `fcconfig.json` or `Temp/UGCLanguage/fcconfig.json`), `Temp/UGCLanguage/editorGen/EditorGenLib.fcc`, and project contract `.fcc` files. Accurately tracks unqualified type/component/enum/function usage (such as `UIWidget` from `Hud.fcc` or `EResUI` from `EditorGenLib.fcc`), eliminating false-positive unused import warnings on standard libraries and contract headers.
  - `no-duplicate-imports`: Properly distinguishes full-module imports (`import "EditorGenLib.fcc" as EditorGenLib`) from member imports (`import Res from "EditorGenLib.fcc"`).
  - `no-self-assignment`: Excludes `DeclarationBlock` and `Collection` nodes from false-positive self-assignment checks.
- **Symbol Indexer & Path Resolution (`src/symbols/indexer.mjs`)**:
  - `resolveImportPath`: Added support for resolving engine library imports from `CorePath` (`fcconfig.json`), editor-generated files (`editorGen`), and Craftland Studio release directories alongside workspace relative paths.

## 1.4.0

- **High-Signal Graphify Knowledge Graph Bridge**:
  - Deterministic, zero-LLM-token AST & Event extraction engine (`src/graphify/extractor.mjs`) extracting modules, public domain contracts, platform decorators, and event topology.
  - **Strict Stop-Symbol Suppression**: Completely filters out standard library symbols (`StdLibrary`, `List`, `Map`, `Math`, `min`, `max`, `clamp`, `log`, `print`) and external extension libraries, eliminating graph hairball artifacts.
  - **Universal Event-Driven Topology**: Accurately recognizes native FC dispatch functions (`DispatchEventToEntity`, `BroadcastCustomEvent`, `DispatchEvent`, `DispatchEventWithPlatform`) and maps them to `event` declarations and `EventListener` handlers.
  - **Docs Anchoring**: Automatically links documentation in `docs/*.md` to corresponding code module nodes via `specifies` edges.
- **Universal Blast Radius & Architecture Query Engine (`src/graphify/query.mjs`)**:
  - **Transitive Explosion Protection**: Reverse-only dependency traversal coupled with Hub-Suppressed Reachability (stops expansion through nodes with in-degree > 20) preventing combinatorial explosion.
  - **Tarjan's SCC Circular Import Detection**: Identifies co-dependent circular import twins and alerts developers/agents to review both files simultaneously.
  - **Symbol Ambiguity Detection**: Disambiguates identically named functions (e.g. `InitializePlayer` across 22 files), returning candidate disambiguation lists or requiring qualified `<Module>.<Function>` names.
- **CLI Tooling**:
  - `npm run graphify`: Rebuilds the entire project knowledge graph to interactive HTML (`graph.html`), Obsidian markdown vault (`obsidian/`), and architectural summary (`GRAPH_REPORT.md`).
  - `npm run graphify:query -- <symbol-or-file> [--json]`: Compact impact analysis tool tailored for AI Agent context injection.

## 1.3.0

- **Language Server & IDE Experience (`src/symbols/`)**:
  - Concrete Symbol Extraction & Workspace Indexer: Document Symbols outline, Smart Autocompletion with dot-access & local scope, clickable Document Links, Folding Ranges, and Workspace Symbol Search (`Ctrl+T`).
  - Safe definition and signature yielding to the official extension to avoid duplicate VS Code popups.

## 1.1.2

- **Multiline Collection Preservation**: Preserve multiline collections in auto mode and add `wrap.collections` `preserve` option.

## 1.1.1

- **Call Wrapping Preservation**: Added `wrap.calls` `preserve` mode (default) to keep single-line function calls authored.

## 1.1.0

- **Declaration Alignment & VS Code DX Upgrade**:
  - Aligned names, types, and equals signs in enums, tuples, and graph member declarations.
  - Default sort imports with attached comments and `organizeImports` command.
  - Canonical condition headers support.

## 1.0.0

- Production release of fc-format-v5 zero-dependency Wadler-Leijen layout engine with lossless comment/trivia preservation.

## 0.9.0

- Default `wrap.parameters` to `preserve`: keep authored parameter break
  positions while normalizing safe spacing/indentation. Retain explicit
  `auto`, `always` and `never` choices for declarations and function types.
- Preserve capped source blank lines between commented collection rows,
  leading/trailing comments and footer comments, including nested collections.
- Wrap arithmetic/bitwise chains at binary operators, fitting operands
  independently so long concatenations do not split small nested calls first.
- Layout Modularization: split monolithic printer logic into dedicated layout
  submodules (`layout/chain.mjs`, `layout/collections.mjs`, `layout/comments.mjs`,
  `layout/declarations.mjs`, `layout/expressions.mjs`, `layout/file.mjs`, `layout/statements.mjs`).
- Complete JSDoc Type System: full `@typedef` type contracts across all 23 core
  modules without requiring a TypeScript build step.
- CLI Disk Caching: added `--cache`, `--cache-location`, and `--cache-strategy`
  (`metadata`/`content`) with atomic `.fcfmtcache` writes to skip unchanged files on warm runs.
- VS Code Range Formatting: added `vscode.languages.registerDocumentRangeFormattingEditProvider`
  with line-boundary snapping and Myers line-level diffing (`computeLineHunks`) for `Ctrl+K, Ctrl+F`.
- VS Code Config Caching: added in-memory `.fcfmt.json` cache with file watcher invalidation.
- Documentation Architecture Overhaul: rewrote all technical documentation (`ARCHITECTURE.md`,
  `GRAMMAR_AND_SYNTAX.md`, `STYLE_GUIDE.md`, `TESTING_AND_VERIFICATION.md`, `TROUBLESHOOTING.md`)
  and safely archived historical design drafts to `docs/history/`.
- Add reported-source, exact-output, grammar, idempotence, CLI/editor and
  installed-VSIX regressions; update schema, types and configuration examples.

## 0.8.0

- Reject audited invalid import clauses, decorators, binding/signature types,
  positional tuple initializers, malformed LocString arguments and bracket list
  literals. Retain contextual module/parameter names and valid header forms.
- Add spacing.operators, spacing.brackets and optional imports.sort. Assignment
  spacing defaults to inherit; explicit spaced/compact settings remain valid.
- Support line/block source ignores with protected bytes and marker diagnostics.
- Reflow commented collections with row attachments and independent alignment.
- Distinguish function-pointer parameter lists and cast calls in the printer.
- Preserve raw import path spelling and parse anonymous function bodies as
  statement blocks. Validate builtin decorator arguments and placement while
  retaining valid header decorators and custom enum-entry annotations.
- Add negative/positive grammar, exact output, CLI/editor and compiler regressions.

## 0.7.0

- Restore canonical column alignment for broken map/struct initializers with
  `alignment.collections` (default true).
- Add `indent.continuation` (default 1 level) for logical-expression tails.
- Apply logical wrapping to assignments, returns, arguments and collection
  values as well as conditions; distinguish grouping parentheses from calls.
- Recognize spaced builtin type/component arguments and canonicalize shift
  pairs without changing their tokens.
- Add explicit output regressions for the reported layouts, reviewed v4
  contracts, config/CLI/editor controls and installed-VSIX behavior.

## 0.6.0

- Reject split compound operators, missing operands and misplaced postfix updates
  in statements, conditions, calls and collections before returning output.
- Share operator roles between parser and printer. Parenthesized operands now
  print `a += (b)` and `a >= (b)`.
- Recognize component type arguments after globalEntity, index and call targets.
- Bundle configuration completion/validation schema and user docs in VSIX.
- Add portable test discovery that excludes Extension Host harnesses.
- Add CLI `--version`, checked against extension release metadata.
- Rewrite quick starts, document v3/v4 migration, troubleshooting and ownership.

## 0.5.1

- Keep postfix increment/decrement attached to identifiers, members and indexes.
- Bind unary operands after compound assignments and comparisons.
- Preserve separators between repeated unary signs to prevent token merging.
- Add reviewed v4 operator contracts, compiler fixtures and installed-VSIX tests.

## 0.5.0

- Add shared project config, CLI and VS Code formatting, preview and config explain.
- Add assignment/comma spacing, blank-line controls, generated schema and types.
- Validate corpus output, fixture compilation and rollout on disposable copies.
