# Panduan Deployment Perusahaan (Enterprise Deployment & Security Guide)

Dokumen ini memandu tim IT perusahaan dan karyawan untuk men-deploy, mengamankan, serta mengoperasikan **Cakapp** secara menyeluruh di **Website Portal (`web/`)**, **Aplikasi Desktop (`app/`)**, dan **Database Cloud (Neon PostgreSQL)**.

---

## 1. Pemisahan Komponen: Website vs Desktop `.exe`

| Komponen | Lokasi Kode | Target Deployment | Database | Fungsi Utama |
| --- | --- | --- | --- | --- |
| **Website Portal** | `web/` | **Vercel** (Next.js App Router) | **Neon PostgreSQL** (100% langsung, tanpa SQLite) | Halaman beranda, login/register **BetterAuth**, Dashboard rapat web, Audio Studio web, RAG Search & Ask AI, manajemen Workspace tim, tautan share publik (`/share/[token]`), halaman unduh `/download`, dan proxy AI Cloud (`/api/ai/*`, `/api/sync`). |
| **Aplikasi Desktop** | `app/` | **PC Karyawan** (`Cakapp-windows-x64.exe` / `.dmg` / `.AppImage`) | **SQLite Lokal** (`yogurt.db`) + **Sync Neon PostgreSQL** | Deteksi panggilan rapat (Zoom, Meet, Teams, Slack), perekaman audio dual-track tanpa bot, Whisper STT lokal, ringkasan offline via Local LLM (`node-llama-cpp`), penyimpanan lokal offline queue, dan sinkronisasi dua arah ke Cloud/Portal Web. |

---

## 2. Panduan Instalasi untuk Karyawan (`TC-5.1`)

### Langkah 1: Unduh Installer Resmi
1. Buka halaman `/download` pada portal web perusahaan (atau langsung dari GitHub Releases repositori resmi).
2. Pilih installer sesuai sistem operasi:
   * **Windows (64-bit):** `Cakapp-windows-x64.exe`
   * **macOS (Universal Apple Silicon & Intel):** `Cakapp.dmg`
   * **Linux:** `Cakapp.AppImage`

### Langkah 2: Instalasi & Setup Awal
1. Jalankan `Cakapp-windows-x64.exe` dan ikuti wizard instalasi (pemasangan default per-user sehingga tidak memerlukan hak Administrator IT).
2. Buka **Cakapp** dari Start Menu atau Desktop shortcut.
3. Pilih mode penggunaan:
   * **Akun Kantor (Cloud Sync + Web Portal):** Masuk dengan akun yang terdaftar di portal web agar notulen, transkrip, folder, dan rekaman tersinkronisasi ke Dashboard Web.
   * **Mode Offline / Lokal:** Tetap bisa merekam rapat dan membuat ringkasan memakai model AI lokal tanpa koneksi internet; saat kembali terhubung dan masuk akun, perubahan di `sync_queue` akan disinkronkan ke cloud.
4. Pada menu **Settings -> AI Engine**, pilih antara **AI Lokal (Gratis & Offline)**, **Cloud AI Portal**, atau masukkan **BYOK API Key** sendiri (disimpan terenkripsi lewat OS Credential Vault / Electron `safeStorage`).
5. *(Opsional)* Pada menu **Settings -> Backup -> Auto-save Markdown folder**, pilih folder lokal (misalnya vault **Obsidian**, **Dropbox**, atau **Google Drive**) agar salinan file `.md` tiap rapat diperbarui otomatis; aplikasi juga meminta konfirmasi jika ditutup saat rekaman masih berjalan.

---

## 3. Panduan Setup Backend & Infrastruktur untuk Tim IT

### A. Database Neon PostgreSQL & Row-Level Security (RLS)
Aplikasi desktop (`app/src/main/neon.ts`) dan portal web (`web/src/lib/meetings.ts`) otomatis menginisialisasi tabel dan kebijakan RLS saat pertama kali terhubung ke Neon PostgreSQL:
* **Tabel inti:** `profiles`, `workspaces`, `workspace_members`, `folders`, `meetings`, `transcripts`, `notes`, `meeting_audio_chunks`, serta tabel BetterAuth (`user`, `session`, `account`, `verification`).
* **Mekanisme RLS PostgreSQL (`cakapp_tenant`):**
  * Pemilik database default di Neon (`neondb_owner`) memiliki atribut `NOBYPASSRLS = false` (`rolbypassrls = true`), sehingga policy biasa bisa terlewati jika query berjalan sebagai owner langsung.
  * Sistem secara otomatis membuat role non-privileged `cakapp_tenant` (`NOLOGIN NOBYPASSRLS`) dan menjalankan `FORCE ROW LEVEL SECURITY` pada seluruh tabel data pengguna (`profiles`, `folders`, `meetings`, `transcripts`, `notes`, `workspaces`, `workspace_members`, `meeting_audio_chunks`).
  * Seluruh query web (`runWithRls` di `web/src/lib/meetings.ts`) dan sync desktop (`runNeonRls` di `app/src/main/neon.ts`) dieksekusi di dalam transaksi SQL:
    `SET LOCAL ROLE cakapp_tenant` + `set_config('app.current_user_id', ...)` + `set_config('app.current_user_email', ...)` + `set_config('app.share_token', ...)`.

### B. Variabel Lingkungan Portal Web (Vercel / `.env.local`)

```env
# 1. Neon PostgreSQL (Wajib)
DATABASE_URL="postgresql://neondb_owner:<PASSWORD>@<HOST>-pooler.aws.neon.tech/neondb?sslmode=require"
DATABASE_URL_UNPOOLED="postgresql://neondb_owner:<PASSWORD>@<HOST>.aws.neon.tech/neondb?sslmode=require"

# 2. BetterAuth & URL Portal (Wajib)
BETTER_AUTH_SECRET="<random-32-char-secret>"
BETTER_AUTH_URL="https://portal.perusahaan.co.id"
NEXT_PUBLIC_APP_URL="https://portal.perusahaan.co.id"

# 3. OAuth Google Workspace (Opsional)
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""

# 4. Upstash Redis Rate Limiting & Budget Guard AI Proxy (Direkomendasikan untuk produksi)
UPSTASH_REDIS_REST_URL="https://<endpoint>.upstash.io"
UPSTASH_REDIS_REST_TOKEN="<token>"

# 5. Kunci Cloud AI Terpusat & Kontrol Biaya (Opsional / BYOK tetap didukung)
GEMINI_API_KEY=""
OPENAI_API_KEY=""
ANTHROPIC_API_KEY=""
AI_DAILY_BUDGET_USD="5"
AI_ALLOW_PREMIUM="false"
AI_KILL_SWITCH="false"
```

Untuk desktop `.exe` di lingkungan pengembangan atau build kustom internal, `AI_API_BASE_URL` (atau `BETTER_AUTH_URL` / `WEB_PORTAL_URL`) menentukan alamat Portal Web tujuan auth dan sinkronisasi (`/api/sync` dan `/api/ai/*`).

### C. Build Installer Desktop Production (`.exe` / `.dmg` / `.AppImage`)
> **Penting untuk Tim Build Windows:** Skrip `app/scripts/native.mjs` mengkompilasi helper native Rust (`Cakapp-audio.exe`, `Cakapp-system.exe`, `Cakapp-mcp.exe`) untuk perekaman audio WASAPI dan deteksi UI Windows. Jika `cargo` dan MSVC Build Tools tidak terpasang pada mesin lokal, skrip akan membuat stub 0-byte (tidak layak rilis untuk perekaman sistem nyata).

Gunakan **GitHub Actions workflow `.github/workflows/release.yml`** (dengan push tag rilis `v*`) atau build pada runner yang memiliki toolchain lengkap (**Node.js 22+**, **pnpm 10**, **Rust + MSVC**, serta **CMake / Vulkan SDK**):

```bash
pnpm --filter @cakapp/app run build
pnpm --filter @cakapp/app exec electron-builder --win --x64 --publish never
node app/scripts/asar-check.mjs app/dist/win-unpacked/resources/app.asar
```

Output lokal terbaru yang telah diverifikasi packaging-nya:
* `app/dist/Cakapp-windows-x64.exe`
* `app/dist/win-unpacked/resources/app.asar` (lulus verifikasi `asar-check.mjs`: hanya memuat bundle aplikasi)

---

## 4. Checklist Audit Privasi & Keamanan Multi-Tenant

* [x] **Isolasi PostgreSQL Tingkat Baris (RLS):** Role `cakapp_tenant` (`NOBYPASSRLS`) + `FORCE ROW LEVEL SECURITY` aktif pada tabel tenant. Karyawan hanya melihat rapat miliknya sendiri, rapat workspace tempatnya diundang, atau rapat `public` dengan `share_token` yang cocok.
* [x] **Validasi Kepemilikan API & RBAC:** `/api/sync` menolak penimpaan UUID rapat/folder milik pengguna lain maupun baris warisan tanpa `user_id` (`403`). `/api/meetings/[id]/share` memverifikasi keanggotaan workspace tujuan, dan `DELETE /api/meetings/[id]/audio` hanya diizinkan untuk peran `owner`.
* [x] **Isolasi SQLite Multi-Akun Desktop:** Seluruh daftar rapat, folder, pencarian (`search`), dan daftar Sampah (`trashed()`) di `app/src/main/store.ts` disaring oleh `scopeUserId`, serta `SyncEngine.flushQueue()` memblokir pengiriman item milik akun sebelumnya saat pengguna berganti akun di laptop yang sama.
* [x] **Sanitasi Log & Respons Error:** `app/src/main/log.ts` dan `app/src/main/byokKey.ts` menyensor Bearer token, Cookie sesi BetterAuth, `x-goog-api-key` / `sk-*` / `gsk_*`, connection string PostgreSQL (`postgresql://...`), dan token deep-link sebelum menulis ke `logs/main.log`. `app/src/main/capture.ts` tidak lagi mencatat potongan teks transkrip pada baris gagal parse, dan `/api/auth/me` tidak mengekspos `err.message` mentah ke klien.
* [x] **Enkripsi Kredensial Lokal:** Token sesi dan BYOK API Key di desktop disimpan terenkripsi menggunakan OS Credential Vault (`safeStorage`), bukan teks polos di SQLite.
* [x] **Isolasi Backup Folder Lokal & Proteksi Rekam:** Fitur **Auto-save Markdown folder** hanya menyinkronkan rapat milik akun aktif (`userId`), sehingga file rapat tidak tercampur saat berpindah akun di PC bersama, dan dialog konfirmasi mencegah rekaman terpotong saat aplikasi ditutup.
