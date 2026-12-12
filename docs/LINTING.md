# Linting, CI và registry luật

## Ba lớp chẩn đoán, một hợp đồng

| Lớp | Sở hữu | Chạy ở đâu |
|---|---|---|
| Cú pháp (parse) | Parser của fc-format (đối chiếu oracle ANTLR chính thức) | Mọi nơi parse file; lỗi parse là **error** hạng nhất |
| Luật code (lint) | `src/lint/rules/` trong repo này | VS Code (extension), `fclint` CLI, CI |
| Data/project checks | `tools/project-check-v2` (Go) trong project host | CI data-gate |

Extension chính thức `craftLandstudio.ffugclanguage` chạy hai language
server (syntax + semantic). Chẩn đoán của nó **không** bị thay thế bởi
linter này: trong editor, hai collection cùng tồn tại và được phân biệt
bằng `source` ("FC Format v5" ở phía ta). Các luật có khả năng trùng với
semantic server được đánh dấu `officialOverlap: "possible"` trong
registry để chính sách tắt/giảm mức xử lý tại một chỗ duy nhất.

## Registry luật

`registry/lint-rules.json` được sinh từ metadata của từng rule
(`scripts/gen-lint-registry.mjs`): id, mô tả, severity mặc định,
category (`correctness|hygiene|style|policy`), tier độ tin cậy
(`A` = đã chứng minh với compiler oracle, được chặn CI ở mức error;
`B` = heuristic, mặc định warn; `C` = phong cách), cờ trùng lặp với
extension chính thức, và `fixable`. Đổi luật phải chạy lại generator;
`tests/lint-config.test.mjs` sẽ đỏ khi registry lệch.

project-check (Go) đọc cùng file này qua cờ `--registry`: nó xác thực
registry tải được và **không có id nào trùng với check-id của Go**
(hai namespace phải rời nhau). Registry là hợp đồng liên-repo duy nhất;
đừng sao chép danh sách luật bằng tay sang nơi khác.

## Cấu hình (`.fclint.json`)

Đặt `.fclint.json` ở gốc project (hoặc thư mục chứa nó đi lên):

```json
{
  "rules": {
    "no-unused-imports": "warn",
    "no-empty-block": "off"
  }
}
```

- `fclint` tự dò file này từ đường dẫn đầu tiên (hoặc dùng `--config <path>`).
- Rule id lạ hoặc severity sai → lỗi cấu hình, exit 2 — không âm thầm bỏ qua.
- Extension VS Code đọc cùng file qua `loadLintConfig` khi `fc-format.linter.enabled`
  được bật.

## Baseline cho cây code cũ

```pwsh
# Ghi baseline từ hiện trạng (chạy từ gốc project):
node tools/fc-format/bin/fclint.mjs --baseline-update tools/fc-format/baselines/plantsvszombies.json Assets/Scripts

# CI: chỉ chẩn đoán MỚI (ngoài baseline) mới tính
node tools/fc-format/bin/fclint.mjs --baseline tools/fc-format/baselines/plantsvszombies.json --max-warnings 0 Assets/Scripts
```

Baseline khớp theo bộ ba (file tương đối theo cwd, ruleId, message) —
không theo số dòng, nên sửa code xung quanh không làm baseline “trượt”.
Sửa một vi phạm đã baseline thì lần `--baseline-update` kế tiếp sẽ tự
loại nó khỏi file. Chạy mọi lệnh baseline từ gốc repo.

## Exit codes của fclint

| Mã | Ý nghĩa |
|---|---|
| 0 | Không error, số warning trong giới hạn `--max-warnings` |
| 1 | Có error (kể cả lỗi parse) hoặc vượt `--max-warnings` |
| 2 | Lỗi sử dụng/config/tool |

Toàn bộ `Assets/Scripts` của PlantsVsZombiesFCC lint trong ~5 giây
(máy dev, 291 file) với 0 dependency ngoài Node ≥20 — đủ rẻ cho cổng PR.
Job mẫu: `.github/workflows/project-check.yml`, job `fc-lint`.

## Chính sách severity hiện tại

- **Tier A (error mặc định):** `no-zero-step-for-loop` (vòng lặp bước 0
  đóng băng engine — hậu quả xác định), `no-duplicate-imports` (chỉ
  trùng alias — đúng `Error_PackageAliasDuplicate` của compiler),
  `duplicate-definition`, `missing-return`, `type-mismatch` (literal
  không tương thích kiểu scalar đã khai báo).
- **Tier B (warn mặc định):** mọi luật heuristic còn lại. Lý do: cơ chế
  của chúng là quét token/CST nông; nâng lên error trước khi có chứng
  minh bằng oracle sẽ tạo dương tính giả và dạy người dùng tắt linter.
- **Không autofix cho `no-assignment-in-condition`:** đổi `=` thành `==`
  chỉ đúng khi đó là lỗi gõ phím; gán có chủ đích trong điều kiện là
  hợp lệ ở một số ngữ cảnh. Autofix duy nhất được phép hiện nay là
  xoá import không dùng (`no-unused-imports`, nhãn `safe`).

## Checker ngữ nghĩa (probe-verified)

Các luật checker trong `src/lint/rules/` (`duplicate-definition`,
`unresolved-identifier`, `unknown-type`, `missing-return`,
`type-mismatch`, `call-arity`, `inferred-type-mismatch`) được xây
trên `src/lint/scope.mjs` (indexer + extractor dùng chung). Độ tin
cậy của chúng không suy ra từ cảm tính:
`scripts/probe-lint-vs-compiler.mjs` chạy cùng một nguồn qua checker
và compiler thật rồi đối chiếu verdict (45/45 PASS tại thời điểm
viết, gồm cả leniency cases). Chạy lại sau mỗi thay đổi luật:

```pwsh
node scripts/probe-lint-vs-compiler.mjs   # SKIP sạch khi không có Studio
```

### Ranh giới coverage đã tuyên bố (ngoài phạm vi này = ngoài claim)

Checker là evaluator trên token span, có chủ đích chỉ phán xét
các dạng đã qua differential probe với compiler thật. Các dạng
sau **nằm ngoài coverage đã tuyên bố** — checker im lặng, và đó
là hành vi đúng cho tới khi có probe ổn định chứng minh ngược lại:

- **Generic-call syntax** (`Id<int>(1)`) và **gán kết thúc bằng
  Map index** (`m["k"] = ...`): từng lật accept/reject theo trạng
  thái `editorGen` cũ (probe6); từ khi `editorGen` được sinh lại
  (2026-12), cả hai đều bị compiler từ chối ổn định trong mọi lần
  chạy (probes 7–11, gồm stability probe 3/3) và đã được đưa vào
  coverage (`call-arity`, `type-mismatch`). Nếu một lần sinh lại
  `editorGen` tương lai làm verdict lật ngược, probe harness sẽ
  fail đỏ ở 3 case này — đó là tín hiệu để rà soát lại, không phải
  lỗi của checker.
- **Kiểu trả về của `return`**: compiler chấp nhận mọi kiểu trả
  về — checker không phán xét.
- **Ép kiểu số→chuỗi** là leniency duy nhất của compiler trong
  gán/đối số; chiều ngược luôn bị từ chối và được checker bắt.

Giới hạn đã biết của checker hiện tại (đừng tin quá phạm vi này):

- Biểu thức là token span, chưa phải AST có thứ tự ưu tiên — type
  check phủ khai báo/gán/đối số cho các dạng đã probe (literal,
  biến, member/index chain, call, binary/unary); arity chỉ khi
  chữ ký resolve được tự tin.
- Resolver là bản nhẹ theo import tường minh; tên nền tảng
  (StdLibrary defines như `UUID`) được nạp qua tập nền tảng đã sinh
  (`src/lint/foundational-types.mjs`, tái sinh bằng
  `scripts/gen-foundational-types.mjs` sau mỗi lần Studio cập nhật).
- Phân tích luồng của `missing-return` là bảo thủ và nông: nhánh
  `if`/`elsif`/`else` rõ ràng thì nhận, vòng lặp không bao giờ được
  tính là đảm bảo return.
- Parser đã reject gán trong điều kiện `if`/`while` như grammar gốc;
  luật `no-assignment-in-condition` chỉ còn là lưới thứ hai cho
  tolerant parse của editor.
