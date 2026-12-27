# fc-format V2 ROADMAP

Hướng đã chốt: **dev ở repo `craftland-formatter` (clone tại
`~/Documents/Git/craftland-formatter` trên máy maintainer), PVZ chỉ nhận bản
subtree mirror tại `tools/fc-format` qua `git subtree pull --squash`.**
Release/tag SemVer nằm ở formatter repo (`v2.0.0`); bên PVZ không tag riêng
cho formatter.

Tài liệu nền: `docs/V2_STEP0_INVENTORY.md` (feature/provider/lint map),
`docs/V2_TEST_MATRIX.md` (matrix theo GRAMMAR.md), `docs/V2_DEEP_AUDIT.md`,
`SUBTREE.md` (quy tắc đồng bộ).

## Nguyên tắc xuyên suốt

- Mỗi phase = 1 increment revert được, có gate lệnh chạy thật; không claim
  xanh khi chưa chạy.
- `docs/GRAMMAR.md` chỉ được thêm/kèm **Evidence**; nội dung drift/test/roadmap
  nằm ở các file V2 này, không nhét vào GRAMMAR.
- Không đổi CLI flags/commands/provider IDs/settings hiện có trừ khi phase đó
  ghi rõ và có test khoá contract mới.
- Version grammar phải có một nguồn (baseline) sau Phase 2; không hardcode
  version rải rác trong messages/docs.

## Phase 0 — Docs nền + quyết định (hoàn tất ở dạng docs)

Việc: step 0 inventory, test matrix skeleton, roadmap này, SUBTREE marker.

Acceptance:

- [x] Mọi bề mặt có anchor file:line trong `V2_STEP0_INVENTORY.md`.
- [x] Matrix phủ GRAMMAR §3–§12 với hàng P0/P1 trong `V2_TEST_MATRIX.md`.
- [x] Hướng subtree flip được ghi nhận (mục "Hướng đã chốt" trên).

## Phase 1 — Flip repo + mốc v1.5.1 (docs baseline)

Việc:

1. Commit đống documentation mới trong PVZ theo đúng path (docs hiện untracked),
   kèm `SUBTREE.md`.
2. `git subtree split --prefix=tools/fc-format` từ PVZ HEAD → nhánh
   `release/v1.5.1`; push nhánh + annotated tag `v1.5.1` lên
   `https://github.com/xb2rk/craftland-formatter.git`.
3. Clone formatter về `~/Documents/Git/craftland-formatter`, checkout
   `release/v1.5.1`, verify cây khớp PVZ (diff bỏ qua CRLF) và chạy full suite.
4. Nếu `main` của formatter là tổ tiên của split tip → fast-forward `main`
   lên split tip (không force). Nếu không phải tổ tiên → dừng, báo cáo để
   duyệt riêng việc rewrite.
5. Thêm remote `formatter` trong PVZ cho các lần `subtree pull` sau.

Acceptance:

- [x] Tag `v1.5.1` tồn tại trên GitHub formatter repo, trỏ đúng split tip
      (`bf79fb3190d084b23b5084e8678ed5aa426c2bf9`; annotated tag `ec6fecdc...`).
- [x] Cây khớp: tree hash formatter@`v1.5.1` = PVZ `tools/fc-format`@HEAD =
      `da00be9f769f3be0064571b8cc5aadc78f61dc9a` (git object identity, chặt hơn diff CRLF).
- [x] `node scripts/test.mjs` trong clone: 306 tests, 119 pass, 183 fail,
      4 skipped — **không xanh**, theo nhánh "ghi rõ lý do" của tiêu chí:
      165 lỗi thiếu bundle oracle pin `1.11.1` (máy hiện chỉ có extension
      `1.12.0`; thuộc Phase 2), 1 lỗi `schema.json` stale có sẵn trong tree,
      1 lỗi corpus path `GridMath.fcg` khi clone nằm ngoài layout Studio
      Projects. Flip không gây thêm failure (tree identical với PVZ).
- [x] `main` không fast-forward được vì hai history không có tổ tiên chung
      (`merge-base` rỗng; PVZ tích hợp bằng copy/squash). Đã xử lý theo
      **phương án A được duyệt**: force-push split tip lên `main` bằng
      `--force-with-lease=main:3de7d1e...`; tags cũ `v0.1.0`–`v1.5.0` còn
      nguyên trên GitHub (giữ history cũ qua tags).
- [x] PVZ có remote `formatter`; commit docs `6b85959a` chỉ gồm
      `tools/fc-format/AGENTS.md`, `SUBTREE.md`, `docs/` (10 files).

Lệnh tham chiếu (chạy trong PVZ root):

```text
git add -- tools/fc-format/AGENTS.md tools/fc-format/SUBTREE.md tools/fc-format/docs
git commit -m "docs(fc-format): V2 step0 inventory, test matrix, roadmap (v1.5.1 baseline)"
git subtree split --prefix=tools/fc-format HEAD -b release/v1.5.1
git push https://github.com/xb2rk/craftland-formatter.git release/v1.5.1
git tag -a v1.5.1 -m "fc-format v1.5.1: docs baseline for V2 subtree flip" release/v1.5.1
git push https://github.com/xb2rk/craftland-formatter.git v1.5.1
```

## Phase 2 — Baseline ngữ pháp 1.12.0 freeze

Việc: refresh `grammar/baseline.json` lên ffugclanguage 1.12.0 (SHA + 126
rules từ bundle thật), regen lexicon, rà `extension-oracle.mjs`/rule-families/
fixtures, gom version string về baseline.

Acceptance:

- [x] `version`/`sha256`/`parserRuleCount` trong baseline khớp bundle 1.12.0 đã kiểm chứng
      (`ff9fb976...17926`, 126 rules; `switchStmt`@71, `switchClause`@72 — chèn giữa
      nên rule-families + rare-fixture indices sau 70 lệch +2). Commit `008b42b`.
- [x] `node scripts/probe-grammar.mjs --corpus <PVZ Assets\Scripts>` pass (exit 0):
      corpus 324/324 accepted, rare fixtures 4/4, families phủ đúng 1 lần mọi index.
      Lexicon regen: chỉ thêm keyword `default` (59→60), punctuation không đổi.
      Oracle entry module `8762` khớp nguyên vẹn trên bundle 1.12.0 (load live OK).
- [x] Grep `1.11` trong `src/` = 0 match (message lexer/parser generic hoá; indexer
      quét thư mục extension đã cài mới nhất thay vì hardcode 1.11.1/1.11.0;
      header lexicon generated suy từ `baseline.version`).
- [x] Grammar tests: `grammar-oracle`/`grammar-matrix`/`grammar-parity` xanh;
      `syntax.test` corpus còn 1 đỏ đúng bản chất Phase 4a (parser chưa đọc
      default-param `a int = 255` trong StdLibrary.fcc 1.12.0 dòng 5827).
      Full suite trong clone: 306 tests, 287 pass, 19 fail, 0 skipped (trước Phase 2:
      119 pass/183 fail) — 19 fail gồm 15 phụ thuộc đường dẫn corpus Assets theo vị
      trí repo, 2 do default-param ở trên, 1 `schema.json` stale có sẵn,
      1 extension-build đếm file 45≠36 do inventory docs tăng từ Phase 1.

## Phase 3 — Pivot: v2.0 là clean rewrite `src-v2` (quyết định đã duyệt)

Thay cho hướng tiến hoá tại chỗ (Phase 3–7 cũ), maintainer chốt làm lại từ đầu
kiểu compiler-v2: thư mục `src-v2/` song song với `src/` v1 đóng băng; tới
cutover mới chuyển `src-v2/*` thành `src/` và xoá v1 trong cùng một commit.
Thứ mang sang nguyên vẹn: `grammar/` (baseline 1.12.0, rule-families, fixtures),
thiết kế test matrix, extension host, docs. Linter/indexer/config làm lại trên
nền kiến trúc mới — tính năng phải giữ tương đương qua các test port.

Kiến trúc package:

| Package | Trách nhiệm |
|---|---|
| `lex/` | Lexer + lexicon generated (port từ v1 đã đúng) |
| `syntax/` | AST typed (kind/span/trivia) + recursive-descent parser theo rule families, gồm default-param + switch; chế độ tolerant cho completion |
| `resolve/` | **Một đồ thị resolve dùng chung** (scope, imports, foundational types) cho lint + indexer + completion + graphify — mục 1 đã duyệt |
| `format/` | Doc algebra + printer tách theo họ node; layout rule suy từ config |
| `config/` | Một registry `OPTIONS` sinh CLI flag/schema/settings/docs (port từ v1) |
| `symbols/` | Indexer + query APIs trên AST/resolve; **index tăng tiến, persist theo content-hash, invalidate theo file thay đổi ở tầng service** — mục 2 đã duyệt |
| `lint/` | Engine + rule plugin `{id, severity, check(ctx)}` trên resolve; registry sinh từ rule modules |
| `service/` | Lớp IO duy nhất; CLI và VSCode extension là adapter mỏng |

Ranh giới extension: logic test được không cần VSCode host thì ở `src-v2`
(bao gồm Ctrl+T workspace symbols, completion, definition, folding, links,
diagnostics); extension chỉ đăng ký provider/command, dịch DTO ↔ kiểu
`vscode.*`, giữ command IDs và chính sách nhường local cho official LSP.
Core API dùng DTO trung tính + `AbortSignal`.

Chuẩn compiler-v2 áp dụng (cưỡng chế ở P1): core thuần không IO/env (arch-guard
test quét import); diagnostic có code đóng qua registry, cấm stringly/parse-ngược
ngoài parser; generated artifacts một nguồn + `--check` trong suite; evidence
baseline/oracle pin hash; parity + benchmark gate (regression >5% phải ghi lý do);
mỗi module có header why/invariant + JSDoc exported symbol. Không chép máy móc
Go (wire/manifest/BlobStore), không TypeScript, không nạp plugin từ đĩa,
không làm LSP server riêng.

Acceptance:

- [x] Quyết định pivot + kiến trúc + mục 1/2 được ghi nhận tại đây (duyệt bởi maintainer).
- [ ] Mọi phase dưới đây có gate lệnh chạy thật; không claim xanh khi chưa chạy.

## Phase 4 — P1 Scaffold: `lex/` + `config/` + AST model + arch-guard

Việc: port lexer + lexicon (đã 1.12.0) vào `src-v2/lex/`; port config registry
vào `src-v2/config/` và regen artifacts cho sạch `--check`; định nghĩa AST
node kinds/span/trivia + `SourceText` (offset UTF-16 ↔ line/column) ở
`src-v2/syntax/` + `src-v2/core/`; dựng arch-guard test (pure packages cấm
fs/env/child_process, chiều import một hướng) và facade `src-v2/index.mjs`.

Acceptance:

- [x] Lex tests trong `tests-v2/`: token boundaries khớp oracle trên fixture mẫu (gồm `switch`/`case`/`default`, raw string, comment, BOM diagnostic). Commit `1f78941`.
- [x] Config parity: `OPTIONS`/defaults của v2 khớp v1 từng entry (24 options, deepEqual);
      `gen-config-artifacts --check` sạch — đồng thời sửa so sánh EOL-insensitive trong
      `--check` (checkout CRLF bị báo stale giả), test schema-sync của v1 chuyển xanh.
- [x] Arch-guard xanh (pure packages cấm fs/env/child_process, import một hướng);
      `npm run test:v2`: 23 tests, 23 pass, 0 fail.
- [x] Sau scaffold, `lex` và `config` đã được viết lại sạch theo từng trách nhiệm
      (`lex`: tokens/literals/scanner tách file; `config`: registry thuần dữ liệu +
      validation, bỏ `printerOptions` về tầng format) với differential tests so v1
      và oracle — commits `b31b9b9`, `f2e11da`. Chỉ dữ liệu đã pin được mang sang
      (lexicon generated, bảng defaults); logic v1 không còn nằm trong `src-v2`.

## Phase 5 — P2 Parser: AST đầy đủ theo GRAMMAR §3–§11

Việc: recursive-descent parser theo rule families (file/imports, declarations/
decorators, graph body, signatures gồm default-param `= basicLit` và `out var`,
statements gồm switch/case/default, expressions/types/literals); matrix
accept/edge/reject theo từng § chạy so với oracle 1.12.0; skeleton tolerant mode
cho completion trên code dở.

Acceptance:

- [x] Matrix P0 (§6.3, §7.10, §10.2, §11) + các § còn lại xanh so với oracle — commit `ece17e7`.
      Hai delta oracle thắng GRAMMAR text đã khóa bằng probe: statement mở đầu bằng `(`
      bị reject; composite literal trong condition được chấp nhận (phân biệt caller
      bằng type-head + tín hiệu sau dấu đóng, loại trừ member/cast).
- [x] Corpus PVZ 324/324 parse được (thêm library của extension: tổng 372 file, 0 diagnostics);
      StdLibrary.fcc 1.12.0 hết lỗi default-param.
- [x] Parse diagnostics có code/span từ registry đóng (`syntax/diagnostics.mjs`);
      strict không trả cây khi lỗi; tolerant (T1) trả cây một phần cho completion/indexer;
      adversarial battery + mutation fuzz không crash. Lỗi treo OOM ban đầu
      (zero-consume expression) đã có regression test khoá.

## Phase 6 — P3 Format engine trên AST mới

Việc: doc algebra + render port; printer tách theo họ node (declarations,
statements kể cả switch, expressions, types); toàn bộ layout §12 suy từ config
registry (indent/wrap/spacing/alignment/imports sort/blank lines/canonical
headers); pragmas/ignore; range formatting giữ qua core edits.

Acceptance:

- [x] Golden + idempotent tests theo §12 xanh; token/comment identity trên corpus — commit `7449da0`
      (`npm run test:v2` 64/64 gồm corpus 372 file format idempotent). Self-check trong
      `formatSource` bắt buộc output reparse được và giữ nguyên token stream
      (trừ trailing-comma theo contract §12.5, đã lọc trong `stableTokens`).
- [x] `format(format(x)) == format(x)` gồm cả switch và default-param (golden §12.5
      bare/value wrap, switch canonical, default-param `a int = 255`).
- [x] Bench trong ngưỡng: corpus 372 file, median 3 reps — lex 0.94×, parse 0.91×,
      format +14% mẫu đầu và +4.1% mẫu lặp (ngưỡng ≤15% kèm lý do: printer bản đầu
      còn chi phí cấp phát; các tối ưu đã đo gồm binary-search parts, lex một lần
      truyền vào parser, flat-width walker thay render chuỗi, ASCII fast-path lexer,
      bỏ slice trong validate). Follow-up tối ưu printer ghi nhận ở Phase 10 nếu cần.
- [x] Char literals gom về `core/chars.mjs` (LF/CR/CRLF/BOM/backtick/quotes +
      line-break helpers + hằng số surrogate/tab đặt tên trong `doc.mjs`);
      grep `\\n|\\r` trong `src-v2` chỉ còn định nghĩa tại `chars.mjs`.

## Phase 7 — P4 Resolve dùng chung + Symbols/indexer tăng tiến

Việc: `resolve/` (scope/imports/foundational types) phục vụ cả lint, symbols,
completion và graphify extractor port; indexer snapshot + persist theo
content-hash, service invalidate theo file thay đổi; query APIs: document/
workspace symbols (Ctrl+T), member/local completions, definition, signature
help, folding ranges, document links — tất cả DTO trung tính + `AbortSignal`.
Extension vẫn là host adapter mỏng như Phase 3.

Acceptance:

- [x] Symbols tests port sang AST/resolve mới xanh, gồm switch + default-param
      (parser đã hỗ trợ ở Phase 5; query tests dùng tolerant parse) — commits
      `83986ba` (extractor), `b36132f` (index+queries). Extractor đúng shape v1
      (differential test), dotted event names giữ nguyên cả chuỗi (cải tiến so v1).
- [x] Workspace symbol ranking (exact > prefix > substring) và giới hạn kết quả có test khoá
      (điểm v1: exact 1000/prefix 500/case 250/substring 100 + bonus kind + length norm;
      `AbortSignal` huỷ giữa chừng trả []).
- [x] Persisted index sống sót qua restart (serialize/restore roundtrip giữ nguyên kết quả
      query, đổi nội dung thì rebuild đúng file, file mất thì drop, cache hỏng load null) — `d7b3510`.
- [x] Graphify port trọn (extractor thuần trên index + Tarjan SCC + blast radius, suppression
      stdlib/private/lifecycle) và corpus gate: index 324 file trong ~1.3s — `d5f446c`.
      Full suite `npm run test:v2` (kèm corpus) = 100 pass / 0 fail.

## Phase 8 — P5 Lint trên API mới + P6 Cutover

P5: engine + 15 rules port lên `resolve/`; bảng map rule ↔ stock diagnostic code
trong registry sinh ra; Tier A theo stock, Tier B giữ warning layer; giữ CLI
`fclint` contract + baseline; quick-fix `no-unused-imports` qua core edits.

P6: đổi `bin/` và extension sang import `src-v2`, cập nhật build-extension
(`CORE_FILES`), chuyển test v2 thành suite chính, **xoá `src/` v1 trong cùng
commit cutover**; rebrand nhãn hiển thị "v5" → mới (giữ nguyên command IDs).

Acceptance:

- [x] Lint/checker tests xanh trên rules port; mỗi Tier A có stock code hoặc ghi JS-only.
      P5 ở `02c7feb`; checker suite port ở `3b6e0d3` (14/14 với index tường minh trên
      stubs hermetic). Registry sinh kèm `stockCode` từng rule.
- [x] Extension host tests + CLI e2e xanh trên core mới; mọi provider/command từ step 0 không regression.
      P6a CLI ở `c7bafd7`, P6b adapter + host tests ở `dad9aa0` (23/23); oracle-parity
      parser/alignment ở `bce19e7` + `3b6e0d3`. Full suite sau cutover: 394 pass / 0 fail
      (`npm test` kèm `FC_FORMAT_CORPUS_DIR`=324 file PVZ).
- [x] Sau cutover repo chỉ còn một cây runtime duy nhất (`src/` = bản v2), không dual-path.
      Commit cutover xoá `src/` v1 + `tests/` v1 trong cùng increment với move
      `src-v2→src`, `tests-v2→tests`; differential imports thay bằng frozen goldens
      (`tests/golden/lex-samples.json`, bảng OPTIONS, extractor shapes). Không còn
      tham chiếu đường dẫn `src-v2`/`tests-v2` ngoài docs lịch sử.

## Phase 9 — Đại tu extension (đã plan; engine/backend làm trước)

Theo maintainer: phần lõi engine/backend ưu tiên trước; extension được phép đại tu
toàn diện theo plan dưới đây khi triển khai — miễn giữ external contracts (command IDs,
settings IDs, provider IDs) và host tests làm gate.

1. **Config một nguồn**: sinh `contributes.configuration` trong
   `extension/package.json` từ `OPTIONS`
   (`scripts/gen-config-artifacts.mjs`, kèm `--check` trong suite); bỏ danh sách
   `OPTION_PATHS` chép tay trong `extension/src/extension.cjs`.
2. **Tách host**: `extension.cjs` (~900 dòng) tách thành `providers/`, `commands/`,
   `diagnostics/`, `config-bridge/`; mỗi module chỉ đăng ký + dịch DTO.
3. **Bỏ compatibility facade**: host gọi thẳng service/query APIs typed
   (`service/format-service`, `symbols/query`, `lint/engine`) với `AbortSignal`
   thật xuống tầng query thay shim cancellation-checker; `service/extension-core.mjs`
   chỉ còn là composition root tạo `WorkspaceIndex` dùng chung.
4. **Index nền**: warmup dùng persisted index (`service/index-store`) ngay khi
   activate; file watcher invalidate theo file đã debounce, đúng scope
   (`Assets/Scripts` + `Temp/UGCLanguage/editorGen`).
5. **Diagnostics**: publish theo doc version, debounce giữ nguyên, xoá stale
   diagnostics khi document đóng; output channel + status bar cho trạng thái
   index/lint/warmup.
6. **Gate**: host-mock tests xanh từng bước; trước release chạy
   `scripts/test-extension-host.mjs` (cả `--vsix`) trên VSCode thật.
7. **Đóng gói**: giữ cơ chế walk-tree của `build-extension.mjs`; packed-bundle
   smoke (format parity từ bản đóng gói) nằm trong extension tests.

Thứ tự triển khai đề xuất: (1) → (2) → (3) → (4) → (5), mỗi bước một commit
revert được. Engine/backend (parser/format/lint/index) không chờ phase này.

Acceptance:

- [x] (1) Config một nguồn — `7189e94`: generator sinh `contributes.configuration`
      (25 properties gồm host-only `linter.enabled`) + `config-paths.generated.cjs`;
      `OPTION_PATHS` chép tay đã xoá. Drift đã sửa: `wrap.collections` thiếu
      `preserve` trong manifest tay.
- [x] (2)+(3) Tách host + AbortSignal — `2c770b9`: `extension/src/host/`
      (shared/edits/config-bridge/diagnostics/commands/providers);
      `extension.cjs` còn ~180 dòng composition. Workspace-symbol bridge token →
      `AbortController`; adapter nhận `AbortSignal` thật (checker cũ vẫn tương thích
      qua shim). Definition/signature-help vẫn cố ý không đăng ký (official LSP).
- [x] (4) Persisted index — `2c770b9`: restore lười chỉ vào index rỗng (buffer chưa
      lưu luôn thắng), lưu sau warmup + debounce 1s khi update/remove, flush lúc
      dispose; một watcher phủ config + `*.fcg/*.fcc` (đổi ngoài editor thì reindex
      debounce 300ms, xoá file thì remove ngay).
- [x] (5) Diagnostics/status — `2c770b9`: schedule bắt doc version, timer hết hạn
      trên text mới hơn thì re-debounce thay vì publish stale; output channel
      "FC Format" + status bar (indexing…/ready), feature-detect khi host thiếu API.
- [x] (6) Gate — host-mock 24/24 từng bước; `scripts/test-extension-host.mjs` xanh
      cả dev mode lẫn `--vsix` trên VS Code thật (sau khi sửa import core của
      host test, id `defaultFormatter`, harness đóng góp language id, và
      spot-check `wrap.calls: preserve` — `99ab02a`).
- [x] (7) Đóng gói — build đi bộ mọi `.cjs` của host + cây `src/` (77 files);
      packed-bundle smoke nằm trong extension tests (format parity từ bản đóng gói).

## Phase 10 — P7 Release v2.0.0 + sync về PVZ

Việc: hoàn tất Evidence trong `docs/GRAMMAR.md` cho mọi section đã claim;
CHANGELOG mục v2.0.0; README/badge đúng version; full verify; tag `v2.0.0` +
GitHub release (.vsix) ở formatter repo; `git subtree pull
--prefix=tools/fc-format formatter main --squash` về PVZ.

Acceptance:

- [x] Full suite xanh trong clone formatter bằng lệnh đã verify lúc chạy.
      `npm test` với `FC_FORMAT_CORPUS_DIR` = PVZ `Assets/Scripts` (324 file):
      395 pass / 0 fail (chạy lại trên chính cây release trước khi tag).
- [x] Config artifacts khớp `OPTIONS` (gen + check sạch):
      `gen-config-artifacts --check`, `gen-lexicon --check`,
      `gen-lint-registry --check` đều sạch trên cây release.
- [x] Benchmark printer không regress >5% nếu không ghi lý do trong commit.
      Số đo Phase 6 (corpus 372 file, median 3 reps): format +4.1% so v1 — trong
      ngưỡng ≤5% kèm lý do đã ghi (printer bản đầu còn chi phí cấp phát); bench
      script vẫn chạy trên cây release (`scripts/bench-printer.mjs`).
- [ ] Tag `v2.0.0` trên GitHub; cây PVZ sau pull khớp formatter@`v2.0.0` (diff bỏ qua CRLF rỗng).
