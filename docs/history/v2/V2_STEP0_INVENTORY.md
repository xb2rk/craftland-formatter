# fc-format V2 — Bước 0: Verify Inventory (chờ duyệt)

Phạm vi bước 0: chỉ kiểm chứng hiện trạng bằng read/grep/glob. Không sửa code.
Mọi cột "Quyết định V2" là **đề xuất chờ duyệt**, không phải đã chốt.

Nguồn chính: `extension/package.json`, `extension/src/extension.cjs`,
`src/config-registry.mjs`, `registry/lint-rules.json`, `src/lint/rules/index.mjs`,
`src/symbols/indexer.mjs`, `grammar/baseline.json`, `tests/*.test.mjs`,
`docs/V2_DEEP_AUDIT.md`, `compiler-v2/contract/diag_catalog.json` (craftland-toolchain).

## A. Hiện thực git/repo — ĐÍNH CHÍNH (subtree craftland-formatter)

> Đính chính: bản §A trước đây kết luận sai phương pháp. `git subtree` hợp nhất
> vào repo chủ thì thư mục đích **không có `.git` con** và toplevel vẫn là repo
> chủ — đó là đặc trưng của subtree, khác submodule. Thiếu `.git` không chứng
> minh được điều gì về quan hệ repo.

Evidence đã kiểm chứng:

- Repo nguồn tồn tại: `https://github.com/xb2rk/craftland-formatter` —
  `git ls-remote` cho thấy `refs/heads/main` = `3de7d1e...` trùng
  `refs/tags/v1.5.0^{}`; tags từ `v0.1.0` tới `v1.5.0`.
  `README.md:4` trong cây PVZ cũng badge trỏ tới releases của repo này
  (badge ghi `v1.1.2` — cũ hơn release mới nhất `v1.5.0`).
- Trên máy này quan hệ subtree **không còn thấy được**: PVZ chỉ có 3 remote
  (`origin` PlantsvsZombies, `personal` PlantsVsZombiesFCC, `gitcsv`) — không có
  remote formatter; `Documents\Git` không có clone `craftland-formatter`.
  Khả năng cao máy này chỉ có bản snapshot trong PVZ (hoặc remote subtree vốn
  được thêm/fetch theo URL tạm thời lúc release nên không lưu lại).
- Chiều đồng bộ thực tế suy ra từ nội dung: clone formatter ở `main` (= `v1.5.0`)
  so với cây PVZ, bỏ qua khác biệt CRLF/LF thì `extension/package.json` (đều
  `1.5.0`), `grammar/baseline.json`, `src/printer.mjs`, `README.md` **giống hệt**;
  riêng `src/syntax/parser.mjs` bản PVZ có thêm **35 dòng**
  (`validateNoAssignmentInCondition`, gồm cả chỗ gọi trong if/while) mà bản
  release chưa có. History PVZ cho `tools/fc-format` là các commit trực tiếp
  nhỏ lẻ → **bản PVZ là nơi phát triển đi trước, `craftland-formatter` là repo
  release** (tag + GitHub release .vsix).
- Tag `v2.0.0` trong repo formatter **chưa tồn tại** (mới nhất `v1.5.0`) nên
  không đụng gì; tag `v2.0.0` trong PVZ là của game, không liên quan.

### Cách sửa tốt nhất (đề xuất chờ duyệt)

1. **Nối lại link trên máy này:** thêm remote `formatter` cho PVZ trỏ tới
   `craftland-formatter` và fetch tags/heads để đối chiếu được lâu dài
   (chỉ thêm metadata, chưa pull/merge gì).
2. **Chốt chiều đồng bộ một-way, cấm chiều ngược:** sửa ở bản PVZ
   (`tools/fc-format`) → release bằng `git subtree split --prefix=tools/fc-format`
   (hoặc nhánh split) push lên `craftland-formatter` `main` + annotated tag
   `v2.0.0` + GitHub release kèm .vsix. Sau push phải verify cây hai bên khớp
   (diff bỏ qua CRLF). Tuyệt đối không sửa trực tiếp trên formatter repo rồi
   subtree pull đè lên PVZ đang ahead — sẽ mất các commit sau `v1.5.0`
   (ví dụ +35 dòng parser ở trên).
3. **V2 làm ở bản PVZ theo increment** như các § dưới; tới cutover mới split-push
   một lần kèm tag `v2.0.0` ở formatter repo. Badge `v1.1.2` trong README sửa
   theo bản release khi đó.
4. Phương án thay thế (chỉ chọn nếu muốn formatter độc lập hoàn toàn): upstream
   toàn bộ commit PVZ hiện tại sang formatter repo bằng subtree split, từ đó dev
   trong clone formatter riêng và `git subtree pull` vào PVZ mỗi lần phát hành.
   Tốn công chuyển đổi, không cần cho mục tiêu V2.

**Đề xuất chờ duyệt:** chiều (2) — PVZ dev / formatter release, tag `v2.0.0`
nằm ở `craftland-formatter`; bỏ phương án B (tag tiền tố trong PVZ) của bản cũ.

## B. Feature checklist (đã verify)

| Feature | Evidence (file:line) | Test anchor hiện có | Quyết định V2 (đề xuất) |
|---|---|---|---|
| CLI `fcfmt` + `fclint` | `bin/fcfmt.mjs`, `bin/fclint.mjs`; engine `src/cli.mjs`, `src/lint/engine.mjs` | `tests/cli.test.mjs`, `tests/cache.test.mjs`, `tests/lint.test.mjs` | Giữ nguyên flag/mode/exit-code contract |
| Format engine | `src/syntax/{lexer,parser,types,operators,lexicon.generated}.mjs`, `src/{printer,document,render,service}.mjs`, `src/layout/{logical-chain,collection-alignment,declaration-alignment}.mjs` | `tests/syntax.test.mjs`, `tests/printer.test.mjs`, `tests/grammar-*.test.mjs` | Giữ; thêm node-kind mới theo increment |
| Range format | `extension.cjs:709` RangeFormatting provider; `src/diff.mjs` | `tests/diff.test.mjs`, `tests/extension.test.mjs` | Giữ; matrix §12 của V2 phải có hàng range |
| Config SOT | `src/config-registry.mjs:1-30` — header ghi rõ CLI help + JSON Schema + reference cùng suy từ `OPTIONS` | `tests/lint-config.test.mjs` (lint config); CLI config qua `tests/cli.test.mjs` | Giữ nguyên tắc 1 nguồn; thêm option mới = thêm 1 dòng `OPTIONS` |
| Cache | `src/cache.mjs` | `tests/cache.test.mjs` (unit + CLI e2e, content/metadata strategy) | Giữ semantics invalidation |
| Imports organize/sort | `src/imports.mjs`; CodeAction `SourceOrganizeImports` (`extension.cjs:714-738`); keybinding `shift+alt+o` (`extension/package.json:57-63`) | `tests/style-parity.test.mjs` (import sorting) | Giữ |
| Pragmas/ignore | `src/pragmas.mjs` | `tests/style-parity.test.mjs` (source/block/line ignores) | Giữ |
| Graphify | `src/graphify/{extractor,query}.mjs` | `tests/graphify.test.mjs` | Giữ; rà lại khi AST có node mới |
| Grammar oracle/baseline | `grammar/baseline.json` = `1.11.1`, SHA `637270...`, 124 rules; `src/grammar/extension-oracle.mjs`; `src/syntax/lexicon.generated.mjs` | `tests/grammar-oracle.test.mjs`, `tests/grammar-parity.test.mjs`, `tests/grammar-matrix.test.mjs` | Refresh 1.12.0/126 rules ở increment riêng, trước OB56 syntax |

### Parity config đã đếm được (finding bước 0)

- `OPTIONS` trong `src/config-registry.mjs:6-29` có **24** entry.
- VSCode `fc-format.*` trong `extension/package.json:67-212` có **25** property.
- Chênh lệch đúng 1: `fc-format.linter.enabled` (`package.json:208-212`) chỉ tồn tại
  ở VSCode side, không nằm trong `OPTIONS` của formatter. V2 cần ghi rõ đây là
  setting của extension, không phải option format.
- Drift ứng viên: GRAMMAR §12.1 ghi `printWidth` default 100, nhưng code default
  120 ở cả hai nơi (`src/config-registry.mjs:6`, `extension/package.json:69`;
  `100` chỉ là `example`). Cần sửa tài liệu khi làm docs increment — không sửa code.

## C. VSCode provider/command: own hay nhường official (đề xuất chờ duyệt)

Đã đăng ký thật (`extension/src/extension.cjs:691-922`):

| Bề mặt | Anchor | Own / nhường (đề xuất) |
|---|---|---|
| 5 commands `fcfmt.*` | `extension.cjs:900-904`; khai báo `package.json:50-56` | Own — giữ nguyên ID |
| DocumentFormatting / RangeFormatting | `extension.cjs:692,709` | Own |
| CodeActions (chỉ organize imports) | `extension.cjs:714-738` | Own; quick-fix lint chưa có (xem §D) |
| DocumentSymbol | `extension.cjs:739` qua `getFileIndex` | Own |
| Completion (member `.` + local) | `extension.cjs:747-814` qua `getMemberCompletions`/`getLocalCompletions` | Own |
| DocumentLink | `extension.cjs:815` | Own |
| FoldingRange | `extension.cjs:831` | Own |
| WorkspaceSymbol (Ctrl+T) | `extension.cjs:845-894`, tối đa 50 kết quả, query không rỗng | Own |
| Preview content provider | `extension.cjs:895` | Own |
| Diagnostics | `extension.cjs:291,317-371`; parse luôn publish, lint khi `linter.enabled` | Own, cần dedupe với official (xem §D) |
| Definition | Core có `findDefinition` (`src/symbols/indexer.mjs:542`, expose `extension.cjs:1013`) nhưng **không** đăng ký provider | **Nhường official cho local** (chủ ý đã có trong test `tests/symbols.test.mjs:205` "yield local functions to official extension"); phần member/cross-file của core chưa expose — cần chốt khi hardening |
| SignatureHelp | Core có `getSignatureHelp` (`indexer.mjs:689`, expose `extension.cjs:1017`) nhưng **không** đăng ký provider | **Nhường official cho local** như trên; chốt phần cross-file khi hardening |
| Hover / References / Rename / Inlay | Không có | Không thêm trong V2 trừ khi có yêu cầu riêng |

Core assembly tại `extension.cjs:990-1022` nạp `service/config/syntax/diff/lint/imports/symbols/indexer`
và truyền vào `createExtension` — đây là ranh giới test được (host-free) hiện tại, giữ nguyên.

## D. FCLint: map rule ↔ compiler (đề xuất chờ duyệt)

Ownership đã ghi trong `registry/lint-rules.json:5`: code rules thuộc fc-format (JS);
data/project checks thuộc project-check v2 (Go), namespace riêng; `officialOverlap`
là dữ liệu cho chính sách dedupe phía editor. 15 rules tại `src/lint/rules/index.mjs:22-39`.

| Lint rule | Tier/severity (`registry/lint-rules.json`) | Stock/compiler code tương ứng (`compiler-v2/contract/`) | Vai trò V2 (đề xuất) |
|---|---|---|---|
| `call-arity` | A / error | Chưa thấy code arity tương ứng trong phần catalog đã grep | Pre-check tạm; tra catalog đầy đủ trước khi map |
| `duplicate-definition` | A / error | `Error_IdentifierRedefinition` (`diag_catalog.json:189`, `RuleIdentifierRedefinition` `diag_rules_gen.go:37`) | Authority về compiler khi parity xong |
| `missing-return` | A / error | `Error_MissingReturn` (`diag_catalog.json:231`) | Như trên |
| `no-duplicate-imports` | A / error | `Error_PackageAliasDuplicate` (`diag_catalog.json:321`) | Như trên |
| `type-mismatch` | A / error | `Error_AssignmentTypeNotMatch` (`diag_catalog.json:39`) | Như trên |
| `no-zero-step-for-loop` | A / error | Không thấy code tương ứng | Giữ JS-only (safety heuristic riêng) |
| `inferred-type-mismatch` | B / warn | Cùng họ `Error_AssignmentTypeNotMatch` ở mức warn | Giữ warning layer |
| `unknown-type` | B / warn | Gần nhất `Error_IdentifierUndefinedInDomain` (`diag_catalog.json:201`) — cần chốt | Giữ warning layer |
| `unresolved-identifier` | B / warn | `Error_IdentifierUndefined` (`diag_catalog.json:195`), `Error_SymbolIdentifierUndefined` (`:429`) | Giữ warning layer |
| `no-assignment-in-condition` | B / warn | Không thấy code riêng | Giữ warning layer |
| `no-self-compare`, `no-self-assignment` | B / warn | Không | Giữ warning layer |
| `no-unreachable-code` | B / warn | Không | Giữ warning layer |
| `no-unused-imports` | B / warn, `fixable:true` (`lint-rules.json:98-105`) | Không | Giữ; bổ sung quick-fix là hạng mục hardening |
| `no-empty-block` | C / off | Không | Giữ opt-in |

Chính sách kèm theo (đề xuất): 1 bảng map duy nhất `lint-rule-id ↔ stock code`
đặt cạnh `registry/lint-rules.json`; diagnostics trong editor dedupe theo
`(file, range, rule-family)` giữa fcfmt / official LSP / compiler; exit code của
`fclint` CLI giữ nguyên contract nhưng tên gọi trong docs phải phân biệt
"lint exit" với "compile exit".

## E. Cấu trúc code (bản đồ để mở rộng/bảo trì)

Thư mục `src/` (glob `src/**/*.mjs`): syntax (6 file gồm lexicon generated),
symbols (extractor/indexer), lint (+ engines/config/baseline/scope/foundational-types,
15 rules mỗi rule một file), layout (3 file), graphify (2), grammar (oracle 1 file),
và các module gốc: `service, printer, document, render, diff, pragmas, imports,
cli, cache, config, config-registry`.

Điểm mở rộng đã tốt, nên giữ làm nguyên tắc V2:

- Thêm formatter option: 1 dòng trong `OPTIONS` (`config-registry.mjs`) sinh ra
  CLI flag + schema + docs (header file tự ghi tại `:1-4`).
- Thêm lint rule: 1 file trong `src/lint/rules/` + đăng ký ở `index.mjs` +
  regen `registry/lint-rules.json` (`generatedBy` ghi scripts/gen-lint-registry).
- Lexicon là generated từ oracle (`src/syntax/lexicon.generated.mjs`), không sửa tay.
- Layout tách khỏi printer (logical-chain/alignment là module riêng).

Điểm V2 phải xử lý (finding từ audit trước `V2_DEEP_AUDIT.md` §0/§2, chưa re-verify
từng dòng ở bước 0 này): version grammar 1.11.x rải rác ngoài `baseline.json`;
printer xử lý node-kind bằng các set tập trung (thêm node mới phải chạm nhiều chỗ);
`tests/grammar-matrix.test.mjs:31` đang khóa cứng kỳ vọng cũ
`switch is absent from 1.11.0`.

## F. Exit criteria bước 0

- [x] Mọi bề mặt (CLI/lint/VSCode/symbols/graphify/cache/config) có anchor file:line.
- [x] Provider own/defer có bảng đề xuất (§C), lint tier có bảng map (§D).
- [x] Câu hỏi repo/tag có evidence git (§A đã đính chính): subtree
  `craftland-formatter` (mới nhất `v1.5.0` trên GitHub), bản PVZ đi trước +35 dòng
  ở `src/syntax/parser.mjs`; link remote trên máy này chưa có.
- [ ] Chờ duyệt: chiều đồng bộ subtree (§A), bảng own/defer (§C), chính sách FCLint (§D).
- [ ] Chưa verify ở bước 0: `schema.json`/`config.d.ts` có khớp `OPTIONS` không;
  nội dung `scripts/*` và `baselines/`; chạy thử test suite (không nằm trong bước 0).
