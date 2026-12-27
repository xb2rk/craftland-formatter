# Fixture tests (extensible)

Add a case by creating a folder — no test code changes needed.

## Format fixtures (`tests/fixtures/format/<name>/`)
- `input.fcg` or `input.fcc` — source before formatting
- `expected.fcg` / `expected.fcc` — exact formatted output
- `config.json` (optional) — formatter options object passed to `formatSource`

Runner asserts: format(input) == expected, and formatting is idempotent.

## Parse fixtures (`tests/fixtures/parse/<name>/`)
- `input.fcg` or `input.fcc`
- `expect.ok` (empty/any content) — expect no diagnostics and a parse tree
- OR `diagnostics.json` — expected normalized diagnostics array:
  `[{"code": "...", "severity": "error|warning|info", "message": "..."}]`

## Lint fixtures (`tests/fixtures/lint/<name>/`)
- `input.fcg` or `input.fcc`
- `diagnostics.json` — expected normalized diagnostics (code/severity/message)
- `config.json` (optional) — lint options (e.g. rule toggles)

Notes:
- Runner normalizes lint `ruleId`/parse `code` into `code`.
- Keep fixtures small and focused on one behavior.
- The PVZ corpus tests (`tests/*corpus*` / project tests) remain the large real-world smoke layer; fixtures are the precise, cheap, extensible layer.
