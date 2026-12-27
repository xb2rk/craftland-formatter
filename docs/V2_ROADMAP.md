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

- [ ] Tag `v1.5.1` tồn tại trên GitHub formatter repo, trỏ đúng split tip.
- [ ] Diff cây (bỏ qua CRLF) giữa formatter@`v1.5.1` và PVZ `tools/fc-format`@HEAD rỗng.
- [ ] `node scripts/test.mjs` trong clone formatter xanh (hoặc ghi rõ phần
      skip do thiếu oracle/corpus và lý do).
- [ ] `main` của formatter đã fast-forward **hoặc** có báo cáo divergence chờ duyệt.
- [ ] PVZ có remote `formatter`; không có sửa đổi nào ngoài `tools/fc-format` trong commit docs.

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

- [ ] `version`/`sha256`/`parserRuleCount` trong baseline khớp bundle 1.12.0 đã kiểm chứng; ruleNames có `switchStmt`/`switchClause`.
- [ ] `node scripts/probe-grammar.mjs` (hoặc lệnh probe tương đương đã verify) pass.
- [ ] Grep trong `src/` không còn chuỗi version grammar hardcode ngoài baseline/lexicon generated.
- [ ] Grammar-related tests xanh trước khi sửa syntax.

## Phase 3 — Lấp test matrix P0 (đỏ trước)

Việc: thêm cases §7.10 switch, §6.3/§10.2 default-param, §11 ambiguity vào
`tests/grammar-matrix.test.mjs` và fixtures reject vào
`grammar/compiler-fixtures.json`; thay case cũ "switch is absent from 1.11.0".

Acceptance:

- [ ] Matrix có đủ accept/edge/reject/idempotent cho P0.
- [ ] Tests fail đúng lý do thiếu tính năng (output được ghi trong commit/PR mô tả).
- [ ] Không có test nào bị xoá/nới lỏng để qua một cách lặng lẽ.

## Phase 4 — OB56 syntax (2 increment nhỏ)

4a. Default param `= basicLit` trong function signatures:
parse + print + idempotent; bằng chứng thật gồm `a int = 255` trong StdLibrary.fcc 1.12.

4b. `switch/case/default`: parse + print + idempotent; kiểm tra symbols/folding trong switch block.

Acceptance (cho từng increment):

- [ ] Cases P0 tương ứng xanh; format(format(x)) == format(x) trên cases đó.
- [ ] Token/comment identity giữ nguyên với file hợp lệ.
- [ ] `tests/syntax.test.mjs` + matrix + printer tests xanh; không regression corpus hiện có.

## Phase 5 — IDE hardening

Việc: completion/workspace symbols (Ctrl+T)/folding/links hoạt động với syntax
mới; chốt xử lý definition/signature-help cho member/cross-file (local vẫn
nhường official theo `V2_STEP0_INVENTORY.md` §C); quick-fix cho
`no-unused-imports` nếu làm.

Acceptance:

- [ ] Symbols/extension tests có case với switch + default-param.
- [ ] Hành vi nhường official cho local có test khoá; không popup/inlay trùng lặp.
- [ ] Mọi provider đã đăng ký ở step 0 không regression.

## Phase 6 — FCLint thành warning layer

Việc: bảng map lint-rule ↔ stock diagnostic code trong registry; dedupe
diagnostics fcfmt/official/compiler theo (file, range, rule-family); giữ
`fclint` CLI contract + baseline.

Acceptance:

- [ ] Mỗi rule Tier A có stock code tương ứng hoặc ghi rõ JS-only.
- [ ] Test chứng minh không nhân đôi diagnostic cùng range+family.
- [ ] Exit codes của `fclint` không đổi; `linter.enabled` mặc định không đổi nếu chưa duyệt riêng.

## Phase 7 — Release v2.0.0 + sync về PVZ

Việc: hoàn tất Evidence trong `docs/GRAMMAR.md` cho mọi section đã claim;
regen config artifacts; sửa badge/version drift trong README; full verify;
tag `v2.0.0` + GitHub release (.vsix) ở formatter repo; `git subtree pull
--prefix=tools/fc-format formatter main --squash` về PVZ.

Acceptance:

- [ ] Full suite xanh trong formatter clone (`node scripts/test.mjs` hoặc lệnh đã verify lúc chạy).
- [ ] Config artifacts khớp `OPTIONS` (gen + check sạch).
- [ ] Benchmark printer không regress >5% nếu không ghi lý do trong commit.
- [ ] Tag `v2.0.0` trên GitHub; cây PVZ sau pull khớp formatter@`v2.0.0` (diff bỏ qua CRLF rỗng).
- [ ] CHANGELOG có mục v2.0.0; README badge đúng version hiện hành.
