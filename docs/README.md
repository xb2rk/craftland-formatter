# Docs Index — fc-format

| Tài liệu | Vai trò | Tính chất |
|---|---|---|
| [`GRAMMAR.md`](./GRAMMAR.md) | Grammar/syntax/layout contract của FC (canonical) | **Canonical** |
| [`STYLE_GUIDE.md`](./STYLE_GUIDE.md) | Hướng dẫn style dễ đọc cho người dùng | Current (human-facing) |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Kiến trúc formatter/lint/extension | Current |
| [`CONFIG_REFERENCE.md`](./CONFIG_REFERENCE.md) | Reference option config (generated từ registry) | Generated/current |
| [`LINTING.md`](./LINTING.md) | Lint rules/config/baseline/exit code | Current |
| [`TESTING_AND_VERIFICATION.md`](./TESTING_AND_VERIFICATION.md) | Cách verify + invariants | Current |
| [`TROUBLESHOOTING.md`](./TROUBLESHOOTING.md) | Chẩn đoán sự cố thường gặp | Current |
| [`history/v2/V2_DEEP_AUDIT.md`](./history/v2/V2_DEEP_AUDIT.md) | Deep audit + feature-preservation matrix + V2 acceptance criteria | History (v2 planning) |
| [`history/v2/V2_STEP0_INVENTORY.md`](./history/v2/V2_STEP0_INVENTORY.md) | Bước 0: verify inventory (providers own/defer, lint↔compiler map, repo/tag) | History (v2 planning) |
| [`history/v2/V2_TEST_MATRIX.md`](./history/v2/V2_TEST_MATRIX.md) | Bước 1: test matrix skeleton theo GRAMMAR.md | History (v2 planning) |
| [`history/v2/V2_ROADMAP.md`](./history/v2/V2_ROADMAP.md) | V2 roadmap / phase plan | History (v2 planning) |
| [`GRAMMAR_AND_SYNTAX.md`](./GRAMMAR_AND_SYNTAX.md) | Redirect stub tới canonical grammar | Redirect stub |
| [`history/`](./history/) | Evidence/probe/phase design cũ | Historical |

## Quy ước
- Nguồn sự thật ngôn ngữ: `GRAMMAR.md`.
- Nguồn sự thật config option: `../src/config-registry.mjs` + generated artifacts.
- Nguồn sự thật lint rule IDs/severity: `../registry/lint-rules.json`.
- Không viết spec song song với `GRAMMAR.md`; snapshot cũ đưa vào `history/`.
