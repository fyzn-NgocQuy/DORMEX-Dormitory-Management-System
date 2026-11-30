# DORMEX – Hệ thống quản lý ký túc xá UTC2

DORMEX là ứng dụng quản lý ký túc xá gồm giao diện dành cho sinh viên, nhân viên quản lý và quản trị viên.

## 1. Yêu cầu hệ thống

- Windows 10/11.
- Node.js **20.19+ hoặc 22.12+** (khuyến nghị bản LTS mới).
- npm (được cài kèm Node.js).
- Kết nối Internet ở lần chạy đầu tiên để tải các thư viện npm.

Kiểm tra cài đặt bằng PowerShell hoặc Command Prompt:

```powershell
node -v
npm -v
```

## 2. Chạy nhanh bằng run.bat

1. Giải nén toàn bộ dự án vào một thư mục.
2. Mở thư mục gốc DORMEX (thư mục có `run.bat`, `build.bat` và `package.json`).
3. Nhấp đúp `run.bat`.
4. Chờ chương trình kiểm tra/cài thư viện, build giao diện và khởi động máy chủ. Mỗi lần chạy, script sẽ kiểm tra dependencies để tránh dùng bộ thư viện cũ hoặc cài dở.
5. Mở trình duyệt tại: **http://localhost:3000**.

Giữ cửa sổ `run.bat` mở trong khi sử dụng website. Nhấn `Ctrl + C` trong cửa sổ đó để dừng máy chủ.

## 3. Build riêng bằng build.bat

Chạy `build.bat` để cài thư viện nếu cần và biên dịch giao diện vào thư mục `dist` mà không khởi động máy chủ.

Có thể chạy bằng cách nhấp đúp `build.bat`, hoặc mở PowerShell tại thư mục dự án và nhập:

```powershell
.\build.bat
```

## 4. Chạy bằng lệnh npm (tùy chọn)

```powershell
npm install
npm run build
$env:NODE_ENV="production"
$env:PORT="3000"
npm run start
```

## 5. Cấu hình môi trường

Dự án có file `.env.example` làm mẫu cấu hình. Sao chép thành `.env` nếu cần cấu hình các dịch vụ/API bên ngoài. Những chức năng cần khóa API riêng sẽ không hoạt động nếu chưa cấu hình khóa tương ứng; website và các chức năng quản lý cốt lõi vẫn có thể chạy mà không cần khóa Gemini.

## 6. Dữ liệu

Máy chủ sử dụng cơ chế lưu trữ dữ liệu cục bộ của dự án. Không xóa hoặc di chuyển thư mục dữ liệu khi ứng dụng đang chạy. Nên sao lưu dữ liệu trước khi cập nhật hoặc thay thế source code.

## 7. Xử lý lỗi thường gặp

- **`node` hoặc `npm` không được nhận diện:** cài Node.js, chọn tùy chọn thêm Node vào PATH trong quá trình cài đặt, sau đó đóng và mở lại Terminal.
- **Lỗi `npm ERR! ERESOLVE` liên quan `vite` và `esbuild`:** phiên bản `esbuild` đã được đồng bộ với Vite 8 trong `package.json`. Nếu trước đó đã cài thư viện lỗi, hãy đóng server, xóa thư mục `node_modules` (không xóa thư mục dữ liệu), rồi chạy lại `run.bat`. Có thể chạy `build.bat` trước để kiểm tra build.
- **Lỗi phiên bản Node/Vite:** cập nhật Node.js lên 20.19+ hoặc 22.12+.
- **Cổng 3000 đang được sử dụng:** đóng ứng dụng đang dùng cổng này rồi chạy lại `run.bat`.
- **Lỗi tải thư viện:** kiểm tra Internet, sau đó chạy lại `run.bat` hoặc `build.bat`.
- **Website không mở được:** kiểm tra cửa sổ chạy máy chủ để xem lỗi; đảm bảo máy chủ vẫn đang chạy và truy cập đúng `http://localhost:3000`.

## 8. Cấu trúc chính

- `src/`: mã nguồn giao diện và logic nghiệp vụ.
- `public/`: tài nguyên tĩnh.
- `server.ts`: máy chủ Express và API.
- `dist/`: giao diện sau khi build.
- `run.bat`: build và chạy ứng dụng ở chế độ production.
- `build.bat`: chỉ build ứng dụng.
