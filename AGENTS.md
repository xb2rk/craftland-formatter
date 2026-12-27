# AGENTS.md — fc-format (fcfmt / fclint)

Quy chiếu cho agent làm việc trong `tools/fc-format`. Khi xung đột với "cho nhanh", ưu tiên an toàn ngữ nghĩa.

## Đọc trước
1. `AGENTS.md` (file này)
2. `README.md`
3. `docs/GRAMMAR.md` — **canonical grammar/syntax/layout contract** (nguồn ngôn ngữ; đã reconcile A1..A6, có mục OB56/extension-observed)
4. `docs/ARCHITECTURE.md` — pipeline formatter/lint
5. `docs/README.md` — vai trò từng tài liệu
6. `src/config-registry.mjs` — **single source of truth** cho option config
7. `registry/lint-rules.json` — registry rule lint

## Ràng buộc
- Node `>=20`, ESM thuần (`type: module`), **không dependency runtime**, không TS build step.
- Không thêm toolchain/bundler/dependency mới trừ khi được yêu cầu rõ ràng.
- Giữ hành vi cross-platform; script nội bộ dùng Node.

## Lệnh chuẩn
- Test tất cả: `node scripts/test.mjs` (hoặc `npm test`)
- Test nhóm: `npm run test:grammar` / `npm run test:syntax` / `npm run test:printer` / `npm run test:cli` / `npm run test:extension`
- Check format: `npm run format:check` (hoặc `node bin/fcfmt.mjs --check <file...>`)
- Lint: `npm run lint -- <file...>`
- Regen config artifacts: `npm run config:generate` ; verify: `npm run config:check`
- Build extension adapter: `npm run build:extension`
- Probe grammar/compiler (khi đụng syntax): `npm run probe:grammar` / `npm run probe:compiler`

## Bản đồ code
- `bin/fcfmt.mjs`, `bin/fclint.mjs` — CLI entrypoints.
- `src/cli.mjs` — args/mode/cache/write/exit code.
- `src/service.mjs` — service chung CLI/editor (resolve config + format).
- `src/syntax/lexer.mjs` — tokenize lossless + trivia/EOS.
- `src/syntax/parser.mjs` — CST/parser + role tagging + diagnostics.
- `src/syntax/types.mjs` — parse type/parameter list.
- `src/syntax/operators.mjs`, `src/syntax/lexicon.generated.mjs` — operator/keyword tables.
- `src/printer.mjs` — CST -> Doc IR.
- `src/layout/*.mjs` — logical chain / collection & declaration alignment.
- `src/document.mjs`, `src/render.mjs` — Wadler-Leijen IR + renderer.
- `src/config.mjs`, `src/config-registry.mjs` — config resolve/registry/validation.
- `src/lint/*` — lint engine/config/baseline/rules.
- `scripts/lib/extension-oracle.mjs` + `grammar/baseline.json` — oracle pinned theo extension bundle (dev-only, không vào runtime).
- `extension/src/extension.cjs` — VS Code adapter.
- `scripts/*` — test/build/gen/probe/bench.
- `tests/*.test.mjs`, `tests/fixtures/**` — node:test suites.

## Invariants (không được phá)
- **Không đổi semantics** code FC hợp lệ.
- **Token/comment safety**: không mất/merge/split token làm đổi nghĩa.
- **Idempotent**: `format(format(x)) == format(x)`.
- **Trivia/literal safety**: giữ nguyên bytes string/raw string/comment/JSDoc theo rule; tôn trọng EOL/final-newline policy.
- Newline legality theo grammar/compiler (đặc biệt `return`, `else`, operator/comma split, call close rules).
- Mọi thay đổi syntax/layout phải có test + fixture/corpus evidence.

## Khi đổi gì phải cập nhật gì
- Đổi option formatter: sửa `src/config-registry.mjs` → `npm run config:generate` → commit `schema.json`, `config.d.ts`, `docs/CONFIG_REFERENCE.md`.
- Đổi lint rule: sửa rule + `registry/lint-rules.json` + tests + `docs/LINTING.md`.
- Đổi grammar/parser/printer: sửa code + tests (`grammar-*`, `syntax`, `printer`, layout) + cập nhật `docs/GRAMMAR.md` (canonical). Ghi note lịch sử vào `docs/history/` khi là evidence/probe snapshot.
- Đổi CLI: sửa `src/cli.mjs` + test CLI + README/docs liên quan.

## Docs policy
- `docs/GRAMMAR.md` = canonical.
- `docs/GRAMMAR_AND_SYNTAX.md` = redirect stub (legacy archived ở `docs/history/`).
- `docs/history/*` = lịch sử/evidence/design, không phải spec hiện hành.
- Tránh hardcode số test/fixture trong docs; ưu tiên command và invariant.

## Kỷ luật xác nhận
- Không claim "đã verify/fixed" nếu chưa chạy lệnh.
- Khi đụng format/grammar: chạy tối thiểu nhóm test liên quan; thay đổi lớn chạy `node scripts/test.mjs`.
- Khi gặp feature OB56/grammar mới: đi theo bằng chứng (extension parser/oracle/stock probe) trước khi implement.
