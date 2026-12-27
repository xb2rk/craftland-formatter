# fc-format V2 — Bước 1: Test Matrix theo GRAMMAR.md (skeleton, chờ duyệt)

Tài liệu này là **khung matrix** (bước 1 dạng docs). Chưa viết test code.
Việc viết test code thật chỉ bắt đầu sau khi duyệt matrix + sau increment
baseline 1.12.0 (vì oracle hiện pin 1.11.1 — xem `docs/V2_STEP0_INVENTORY.md` §B).

## 1. Harness hiện có (đã verify bằng glob/grep)

22 file `tests/*.test.mjs` + helper `tests/corpus.mjs`:

| File | Vai trò hiện tại | Anchor ví dụ |
|---|---|---|
| `tests/syntax.test.mjs` | Lexer lossless, parser corpus, malformed → diagnostics không có tree, line-break roles | `:26,53,81,92,122` |
| `tests/grammar-oracle.test.mjs` | Đối chiếu oracle extension | (cả file) |
| `tests/grammar-parity.test.mjs` | Parity với fixture compiler | (cả file) |
| `tests/grammar-matrix.test.mjs` | Table-driven oracle accept/reject: 20 cases (collection/control/call) + 1 test cha | `:11-41`; case switch cũ tại `:31` |
| `tests/printer.test.mjs` | Format đầu ra | (cả file) |
| `tests/operator-spacing.test.mjs` | Spacing/unary/postfix/shift | `:17-101` (6 test) |
| `tests/logical-layout.test.mjs` | Wrap logical chains, continuation | `:24-139` |
| `tests/layout-safety.test.mjs`, `tests/layout-regressions.test.mjs` | Line-break safety, regressions layout §12 | `layout-safety :42,51` |
| `tests/style-parity.test.mjs` | Imports sort, pragmas/ignore comments, spacing parity | `:17-105` |
| `tests/trivia-safety.test.mjs` | CRLF/BOM/raw string token spans | `:21,44,51` |
| `tests/collection-alignment.test.mjs`, `tests/declaration-alignment.test.mjs` | Alignment maps/structs/fields/enums | (cả file) |
| `tests/symbols.test.mjs` | Extractor, completions, definition/signature (kèm chính sách nhường official) | `:43-290+` |
| `tests/extension.test.mjs` | Host-free extension (commands/providers/diagnostics) | (cả file) |
| `tests/cli.test.mjs`, `tests/cache.test.mjs`, `tests/diff.test.mjs` | CLI modes, cache, diff/hunks | `cache :39-256` |
| `tests/lint.test.mjs`, `tests/lint-config.test.mjs` | Style/correctness lint rules + severity/config | `lint :6-333` |
| `tests/checker.test.mjs` | Semantic rules (unresolved/unknown-type/missing-return/type-mismatch/call-arity...) | `:19-197` |
| `tests/graphify.test.mjs` | Graph extraction/query | `:12-96` |

## 2. Quy ước matrix (đề xuất chờ duyệt)

- Mỗi hàng GRAMMAR § có đủ 4 loại case khi áp dụng được: **accept/core**,
  **edge**, **reject** (false-positive guard), **idempotent**.
- Case oracle accept/reject: thêm dòng vào bảng table-driven của
  `tests/grammar-matrix.test.mjs` (đặt tên theo §, ví dụ `[§7.10] switch case...`).
- Case malformed cấp parser: fixture trong `grammar/compiler-fixtures.json`
  với `expectParserSuccess:false` (đang dùng bởi `tests/syntax.test.mjs:81`).
- Case format/idempotent/range: `tests/printer.test.mjs` + `tests/style-parity.test.mjs`;
  selection/range qua `tests/extension.test.mjs`.
- Case symbol/lint impact: `tests/symbols.test.mjs`, `tests/checker.test.mjs`,
  `tests/lint.test.mjs`.
- Ưu tiên: **P0** = OB56 (switch, default-param) + ambiguity §11;
  **P1** = các § còn lại; **P2** = range/lint/symbol hardening.

## 3. Matrix theo section (skeleton)

| GRAMMAR § | Core/edge cần thêm | Reject cần thêm | Idempotent/range/lint/symbol | Nơi đặt (đề xuất) | Ưu tiên |
|---|---|---|---|---|---|
| §2 Lexical | keyword `switch/case/default` tokenize; `>>` generic vs shift; raw string | keyword làm identifier | idempotent spacing (`operator-spacing`) | `grammar-matrix` + `operator-spacing` | P0 |
| §3 File/imports | import 2 dạng; `declare static graph` header | library import thiếu alias; dotted alias | import sort idempotent (`style-parity`) | `grammar-matrix` + `style-parity` | P1 |
| §4.1 Decorators | `[accept]`, `[element T]`, `[platform_*]`, nesting theo wrapper | decorator sai vị trí (graph func/event) | symbol outline không vỡ | `grammar-matrix` + `symbols` | P1 |
| §4.2 define/alias/enum/tuple/component | func-point define; enum `[element]` + giá trị âm; tuple default nil/composite | — | alignment fields (`declaration-alignment`) | `grammar-matrix` + `declaration-alignment` | P1 |
| §4.7–4.9 func/event/graph | anon func gán/init; event dotted domain; `declare [static] graph` | decorator trên event listener | symbols trong graph block | `grammar-matrix` + `symbols` | P1 |
| §5 Graph body | field+init, decorator field, func/event trộn | `var` field trong graph | outline/hover-symbol không vỡ | `grammar-matrix` + `symbols` | P1 |
| §6.1–6.2 signature/params (event) | `parameterDecl` thường | default/out trong event params phải reject | — | `grammar-matrix` | P1 |
| §6.3 parametersWithOut | **default param `= basicLit`: int/string/bool/nil/float/color/vector; nhiều default; `out var` giữ nguyên** (mẫu thật: `a int = 255` trong StdLibrary 1.12) | default là general expression phải reject nếu parser chỉ nhận `basicLit` | format idempotent | `grammar-matrix` + `printer` | **P0** |
| §6.4–6.5 result/out-arg | result sau `)`; async không result; call `out var x` | async có result (nếu grammar/compiler cấm) | signature/completion không vỡ | `grammar-matrix` + `symbols` | P1 |
| §7.1–7.6 core statements | return/composite, wait/start, local var (typed/untyped/anonFunc init), compound assign, `i++`, funcPointModify | assignment trong condition (if/while) | multiline call trailing-comma | `grammar-matrix` + `syntax` fixtures | P1 |
| §7.7–7.9 if/for/while | else-if chain; 3-part for; range for có/không paren; while | orphan else; header hỏng | header canonical theo option `syntax.canonicalHeaders` | `grammar-matrix` + `style-parity` | P1 |
| §7.10 switch | **case có expr, default, empty body, nhiều clause, nested switch** | **case thiếu `:`; switch thiếu `{`; `case` ngoài switch** | **idempotent format; folding/symbols trong switch block** | `grammar-matrix` (thay case `:31`), `printer`, `symbols` | **P0** |
| §8 Expressions | precedence đầy đủ; cast `a + b as float`; index/call chain; `typeof` | chuỗi operator hỏng (đã có một phần ở `operator-spacing`) | logical wrap (`logical-layout`) | `grammar-matrix` + `logical-layout` | P1 |
| §9 Types | reserved types; dotted domainType; `List<List<T>>`; func-point type; alias `&`/`\|` | `Foo<Bar>` tùy ý ở type position | alignment | `grammar-matrix` + `declaration-alignment` | P1 |
| §10 Literals/composites | vector/list/map/tuple/struct/LocString flat+broken+trailing comma (đã có nền ở `grammar-matrix:12-24`) | broken không trailing comma (đã có mẫu) | collection alignment | `grammar-matrix` + `collection-alignment` | P1 |
| §10.2 basicLit | mọi dạng basicLit ở vị trí default-param + expression | rune-literal ở vị trí basicLit (chờ pin evidence) | — | `grammar-matrix` | P0 (cùng §6.3) |
| §11 Ambiguity | mỗi mục 11.1–11.8 một cặp accept/reject đối chiếu | false-positive guard từng mục | spacing không merge/split sai token | `grammar-matrix` + `operator-spacing` | **P0** |
| §12 Layout | theo từng option trong `OPTIONS` (24 mục, `config-registry.mjs:6-29`): indent/wrap/spacing/alignment/imports/blankLines/canonicalHeaders | ignore/pragma hỏng → không format | **idempotent mọi option; range-format selection** | `printer` + `style-parity` + `extension` | P1 |

## 4. Trình tự viết test code sau khi duyệt (đề xuất)

1. Thay case `switch is absent from 1.11.0` (`grammar-matrix.test.mjs:31`) bằng
   bộ §7.10 sau khi baseline 1.12.0 có mặt — trước đó giữ nguyên để không đỏ sai lý do.
2. Thêm hàng §6.3/§10.2 (default-param) vào cùng bảng oracle.
3. Thêm fixture reject vào `grammar/compiler-fixtures.json` cho switch/default-param.
4. Mỗi increment syntax đi kèm printer idempotent case + symbol/lint impact case
   trong cùng commit.
5. Chạy theo từng file, cuối increment chạy full suite bằng lệnh của repo
   (tên lệnh lấy từ `package.json` scripts/`docs/V2_DEEP_AUDIT.md` §4, re-verify khi vào increment).

## 5. Exit criteria bước 1 (dạng docs)

- [x] Mọi GRAMMAR §3–§12 có hàng trong bảng §3 ở trên.
- [x] Hàng P0 (§6.3, §7.10, §10.2, §11) có reject + idempotent.
- [ ] Chờ duyệt: quy ước §2 (đặt case ở file hiện có, không tạo cây thư mục tests mới).
- [ ] Chưa làm: viết test code thật (cố ý hoãn tới sau duyệt + baseline increment).
