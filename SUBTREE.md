# Subtree mirror — đọc trước khi sửa

Thư mục này (`tools/fc-format` trong repo PlantsVsZombiesFCC) là **bản subtree
mirror** của repo nguồn:

- Nguồn phát triển: `https://github.com/xb2rk/craftland-formatter`
  (clone tại `~/Documents/Git/craftland-formatter` trên máy maintainer).
- Mọi sửa code/docs của formatter phải làm **trong clone formatter**, không
  sửa trực tiếp tại bản PVZ này. Tag/release SemVer (ví dụ `v2.0.0`) nằm ở
  formatter repo.
- Đồng bộ vào PVZ (từ PVZ root, sau khi formatter đã push):

```text
git remote add formatter https://github.com/xb2rk/craftland-formatter.git   # làm một lần
git subtree pull --prefix=tools/fc-format formatter main --squash
```

- Cấm chiều ngược ở giai đoạn sau flip: không sửa trực tiếp trên formatter repo
  bằng tay rồi pull đè nếu bản PVZ đang có commit riêng chưa upstream; phải
  xử lý divergence bằng subtree split trước (xem `docs/history/v2/V2_ROADMAP.md` Phase 1).
- Roadmap và quyết định kiến trúc (lịch sử v2): `docs/history/v2/V2_ROADMAP.md`,
  `docs/history/v2/V2_STEP0_INVENTORY.md`, `docs/history/v2/V2_TEST_MATRIX.md`
  (đi theo subtree từ formatter repo sau các lần sync).
