## Unduh

| Platform | File |
| --- | --- |
| Windows 10/11 (x64) | `Cakapp-windows-x64.exe` |
| macOS (Apple Silicon, macOS 14.4+) | `Cakapp-macos-arm64.dmg` |
| macOS (Intel, macOS 14.4+) | `Cakapp-macos-x64.dmg` |
| Linux (x64) | `Cakapp-linux-x64.AppImage` atau `Cakapp-linux-x64.deb` |

File `latest*.yml`, `*.blockmap`, `Cakapp-macos-arm64.zip`, dan `Cakapp-macos-x64.zip` dipakai pembaruan otomatis di dalam aplikasi; tidak perlu diunduh manual.

## Cara membuka aplikasi yang belum ditandatangani

Build ini belum ditandatangani (code signing), jadi sistem operasi akan memberi peringatan saat pertama kali dibuka.

**macOS** (belum ditandatangani dan belum dinotarisasi Apple)

1. Buka `Cakapp-macos-arm64.dmg` (Apple Silicon) atau `Cakapp-macos-x64.dmg` (Intel), lalu seret **Cakapp** ke folder **Applications**.
2. Coba buka Cakapp. Jika muncul "Cakapp is damaged and can't be opened" atau "cannot be verified", jalankan di Terminal:

   ```sh
   xattr -cr /Applications/Cakapp.app
   ```

3. Buka Cakapp lagi. Alternatif tanpa Terminal: klik kanan **Cakapp** di Applications, pilih **Open**, lalu **Open** sekali lagi; atau buka **System Settings > Privacy & Security** dan klik **Open Anyway**.
4. Saat pertama merekam, izinkan Microphone, Calendar, dan audio rekaman di System Settings.

**Windows**: jika SmartScreen muncul, klik **More info**, lalu **Run anyway**.

**Linux**

```sh
chmod +x Cakapp-linux-x64.AppImage && ./Cakapp-linux-x64.AppImage
# atau, untuk Debian/Ubuntu:
sudo apt install ./Cakapp-linux-x64.deb
```

Pada Ubuntu 22.04 ke atas, AppImage mungkin memerlukan `libfuse2` (`sudo apt install libfuse2`).
