# FC Formatter v2 — Architecture

Deterministic, zero-dependency formatter/linter/symbol toolchain for Craftland FC (`.fcg`, `.fcc`). Source of truth is the code in `src/`; this doc is a short map (not a second spec).

## Design invariants

- **Zero runtime deps / no build step.** ESM (`.mjs`) on Node >= 20. Types via JSDoc + `jsconfig.json`.
- **One runtime tree.** v1 was deleted at cutover; `src/` is the only runtime.
- **Pure core, IO at the edge.** `lex/ syntax/ resolve/ format/ config/ symbols/ lint/ graphify/ core/` are pure (no fs/env/process). `service/` does IO; `extension/` is a thin VSCode host.
- **Safety over convenience.** Formatter refuses to emit output when parse/pragma/self-check fails; never silently rewrites broken code.
- **Idempotence + trivia preservation.** `format(format(x)) == format(x)`; comments/strings/spacing policy are preserved per config.
- **One config source.** Option registry in `src/config/registry.mjs` generates schema/types/reference and VSCode settings.

## Pipeline (format)

```text
source
  -> lex (src/lex/*)                     lossless tokens + spans
  -> parse (src/syntax/*)                typed CST/AST + diagnostics
  -> pragmas/import organize (format/*)  fcfmt-ignore ranges, optional import sort
  -> print (src/format/*)                Doc IR (Wadler-Leijen)
  -> render (src/format/doc.mjs)         width-aware layout
  -> self-check                          re-lex/reparse + token identity
  -> output or diagnostics (no partial output)
```

## Module map

| Area | Modules | Responsibility |
|---|---|---|
| Core utils | `src/core/chars.mjs`, `source.mjs` | char/line helpers, source text wrapper |
| Lex | `src/lex/scanner.mjs`, `tokens.mjs`, `lexicon.generated.mjs` | lossless lexer, token kinds, generated lexicon |
| Syntax | `src/syntax/parser.mjs`, `ast.mjs`, `nodes.mjs`, `token-stream.mjs` | tolerant/strict-ish structural parser, typed nodes/roles |
| Resolve | `src/resolve/imports.mjs`, `scope.mjs`, `project.mjs` | import resolution, scope/name table, project index |
| Format | `src/format/format.mjs`, `core.mjs`, `doc.mjs`, `parts.mjs`, `spacing.mjs`, `style.mjs`, `pragmas.mjs`, `imports.mjs` | format entry, printer, Doc IR/render, spacing/style, pragmas, import sort |
| Config | `src/config/registry.mjs` | option defs/defaults/validation (single source) |
| Symbols | `src/symbols/extractor.mjs`, `index.mjs`, `query.mjs`, `persist.mjs` | symbol extraction, workspace index, queries, snapshot restore/save |
| Lint | `src/lint/engine.mjs`, `rules/*`, `registry.generated.mjs` | rule engine + rules (Tier A codes from registry) |
| Graphify | `src/graphify/*` | graph/mermaid extraction over resolve/index |
| Service (IO) | `src/service/{cli,config,files,fs-host,discovery,cache,diff,format-service,lint-config,extension-core,index-store}.mjs` | file discovery/config/cache/diff/CLI; extension core composition |
| Entrypoints | `bin/fcfmt.mjs`, `bin/fclint.mjs`, `src/index.mjs` | CLI + public exports |
| VSCode host | `extension/src/extension.cjs`, `extension/src/host/*` | thin adapter: config bridge, diagnostics, commands, providers, edits |

## Safety gates

1. **Parse gate:** no formatted output on parse diagnostics.
2. **Pragma gate:** malformed ignore pragmas fail.
3. **Self-check:** formatted output must re-lex/reparse; token identity preserved (except explicit canonical-header mode behavior).
4. **Range/CLI application:** minimal/range edits; atomic write path in CLI.

## Performance notes (measure before changing)

- Baseline (v2.0.2, PVZ corpus 324 files, Node 24, 3 reps): total 1905ms, median 3.91ms, p95 17.42ms, 0 failures. v1.5.0 same corpus: total 2126ms, median 3.69ms, p95 24.06ms.
- CPU hotspot (v2): `format/doc.mjs` `flatWidth`/`render` dominate, then parts/lexer. Optimize only with bench + full tests.

## Historical docs

`docs/history/v2/V2_ROADMAP.md`, `V2_STEP0_INVENTORY.md`, `V2_DEEP_AUDIT.md`, `V2_TEST_MATRIX.md` are planning/audit history (moved under `docs/history/v2/`); they may mention `src-v2`/v1 cutover stages. The live design is the code + this file.
