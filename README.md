# RTRWNET Management & Billing System

![ISP Management Hero](public/img/hero.png)

Sistem manajemen ISP yang mengintegrasikan **penagihan**, **GenieACS**, **OLT (SNMP)**, **MikroTik** (PPPoE/hotspot/voucher), **peta jaringan (GIS)**, **inventaris**, **WhatsApp/Telegram**, dan **multi-portal** (admin, teknisi, pelanggan, agen) dalam satu platform.

[![GitHub license](https://img.shields.io/github/license/alijayanet/billing-rtrw)](https://github.com/alijayanet/billing-rtrw/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/alijayanet/billing-rtrw)](https://github.com/alijayanet/billing-rtrw/stargazers)
[![Node.js Version](https://img.shields.io/badge/node-24.x-brightgreen)](https://nodejs.org/)

---

## Daftar fitur (sesuai modul di aplikasi)

### Peta jaringan & geografis
- **Koordinat kantor / pusat peta**: `office_lat` dan `office_lng` di `settings.json` menjadi titik acuan peta.
- **Peta admin** (`/admin/map`): **Leaflet** dengan basemap **OpenStreetMap** dan **satelit (hybrid)**; marker **pelanggan** dan **ODP**; garis hubung pelanggan–ODP; penyimpanan **jalur kabel** (polyline) per pelanggan; popup detail, status paket, dan **grafik/trafik PPPoE** (real-time dari MikroTik saat online).
- **Peta teknisi** (`/tech/map`): tampilan geografis pelanggan & ODP, garis ke ODP, popup dengan **chat WhatsApp** dan **buka rute di Google Maps**; opsi **lokasi GPS** perangkat teknisi di peta.
- **Pemilih lokasi di form pelanggan**: dialog peta (satelit) untuk mengisi **latitude/longitude** saat tambah/edit data pelanggan.

### Billing, tagihan & pembayaran
- **Promo & prorata (per paket)**: harga promo untuk **N siklus tagihan pertama** per pelanggan (`promo_price` + `promo_cycles` di paket; counter `promo_cycles_used` di pelanggan, di-reset saat **ganti paket**). **Prorata** untuk **invoice pertama** bila tanggal pasang (`install_date`) jatuh di **bulan yang sama** dengan periode tagihan dan opsi prorata diaktifkan di paket (proporsi sisa hari dalam bulan). Rincian ditulis di kolom catatan invoice (`AUTO: …`).
- **Admin — alat billing**: **Reset siklus promo** (tombol di daftar pelanggan, hanya admin) mengembalikan `promo_cycles_used` ke 0. **Susulan prorata bulan pasang** membuat satu invoice untuk **bulan kalender tanggal pasang** jika belum ada, dengan nominal prorata dari **harga reguler** (bukan promo), untuk menutup kasus tagihan bulan pasang yang terlewat.
- Generate tagihan **per pelanggan** atau **massal**; status lunas/belum lunas; cetak invoice; batalkan pembayaran (unpay) jika diperlukan.
- **Bayar tunggal / bayar massal** dari panel admin; integrasi pembayaran online: **Midtrans**, **Tripay**, **Xendit**, **Duitku** (aktif/nonaktif lewat `settings.json`).
- **Notifikasi WhatsApp pelanggan saat tagihan dibayar**: otomatis terkirim ketika invoice ditandai lunas melalui **agent**, **admin**, **kasir**, atau **approval kolektor** (jika fitur WhatsApp diaktifkan).
- **QRIS / nominal unik**: penugasan & pembersihan kode unik invoice; cocokkan pembayaran dari notifikasi.
- **Webhook pembayaran generik**: endpoint `POST /api/webhook/v1/payment-notif` (dengan `MY_WEBHOOK_SECRET` di `.env`) untuk mencatat notifikasi teks bank/e-wallet dan **otomatis menandai lunas** jika nominal cocok dengan tagihan unik; log tampilan & pembersihan di admin.
- Callback/redirect pembayaran dari portal pelanggan; halaman **isolir** statis `/isolated` (mis. untuk redirect dari MikroTik).

### MikroTik & jaringan
- **Multi-router**: daftar router MikroTik, tes koneksi, **setup firewall** bawaan, pemilihan router per pelanggan.
- Dukungan **RouterOS 7** (menggunakan client API yang kompatibel untuk menghindari error balasan `!empty` pada library lama).
- **PPPoE**: profil, user/secret, sesi aktif, **monitor trafik**; **jam kalong** (ganti profil malam/hari lewat cron); **FUP** (ganti profil saat pemakaian bulanan melewati batas paket).
- **Pencatatan pemakaian (usage)**: sinkron periodik dari counter sesi PPPoE ke database (dapat dimatikan lewat pengaturan `usage_tracking_enabled`).
- **Hotspot**: profil user, user hotspot, sesi aktif hotspot.
- **Voucher hotspot**: template voucher, **batch** generate, sinkron ke MikroTik, cetak batch, export **CSV**, hapus batch.
- **Backup konfigurasi** MikroTik dari panel.

### GenieACS (TR-069 / perangkat pelanggan)
- Daftar perangkat, detail per **tag**; ubah **SSID** / **password Wi‑Fi**, **reboot** CPE; operasi **bulk SSID**.
- Integrasi ke data pelanggan (tag GenieACS) untuk monitoring dari admin/teknisi.

### OLT PON (SNMP)
- Manajemen **OLT** (host, community SNMP, port, merek, kredensial web/Telnet, opsional **port Telnet** & **password enable** ZTE, opsional **API Base URL** untuk delegasi ke [go-api-c320](https://github.com/s4lfanet/go-api-c320)).
- **Statistik ONU** per port; aksi **reboot ONU**, **rename**, **otorisasi ONU**, **konfigurasi WAN** (Telnet OMCI, TR069 GenieACS, atau **REST go-api** untuk ZTE: `POST /api/v1/vlan/onu` — bridge/VLAN; PPPoE tetap Telnet/TR069).

### ODP & infrastruktur pasif
- CRUD **ODP** (titik distribusi) dengan koordinat; ditampilkan di peta bersama pelanggan.

### Pelanggan & data
- CRUD pelanggan: paket, PPPoE, profil isolir, **hari isolir per pelanggan**, **isolir otomatis** per pelanggan, tag GenieACS, **tipe koneksi** / ODP / koordinat.
- **Isolir / buka isolir** manual dari admin (sinkron ke MikroTik).
- **Ekspor** daftar pelanggan; **impor** dari berkas (Excel) dengan upload.
- **Bulk tools** untuk operasi terhadap banyak peranggan/perangkat sekaligus.

### Paket layanan
- CRUD paket harga, kecepatan, deskripsi; opsi **jam kalong** (profil malam); opsi **FUP** (batas GB + profil turun kecepatan).

### Inventaris (gudang)
- Kategori & item; penyesuaian stok; peringatan stok rendah (sesuai implementasi di panel).

### Tiket dukungan
- Daftar tiket (admin); pelanggan dapat **membuat tiket** dari portal; teknisi **ambil tiket** dan **update** penanganan.

### Laporan & dashboard
- Laporan keuangan/agregasi di panel admin; dashboard ringkasan (sesuai halaman utama admin).

### Monitoring & kesehatan sistem
- Halaman **monitoring** (admin/teknisi): CPU, RAM, disk, konektivitas ke layanan terkait.
- API **`/health`** (publik ringan) dan API metrik/stats untuk panel.

### WhatsApp (Baileys)
- Status koneksi, **broadcast** massal dengan jeda/antrian, jeda/lanjut/stop broadcast.
- Pengaturan **pengingat tagihan otomatis** (template pesan + jadwal via cron).
- Tes notifikasi, reset sesi autentikasi bot; integrasi ke tagihan (kirim info invoice via WhatsApp).
- Perintah via WhatsApp:
  - **Admin**: menu admin, billing tools, Mikrotik tools, **cek saldo Digiflazz**, **beli pulsa Digiflazz**, **topup saldo agent**.
  - **Agent**: **beli pulsa Digiflazz** dan cek status transaksi.

### Telegram (opsional)
- Bot admin (aktifkan di `settings.json`); sinkronisasi dari panel bila tersedia.

### Manajemen pengguna internal
- **Super admin / admin / kasir**: sesi terpisah; pembatasan aksi sensitif untuk peran tertentu (`restrictToAdmin`).
- **Teknisi**: akun terpisah, area tugas.
- **Kasir**: akun untuk operasi kasir.
- **Kolektor**: akun untuk **cek tagihan pelanggan** (lunas/belum), buat **pengajuan pembayaran** yang menunggu approval admin/kasir.
- **Audit log**: riwayat aktivitas sensitif (super admin).

### Agen / mitra penjualan
- Portal agen: **bayar tagihan** pelanggan (uang saldo agen), **jual voucher**, **cetak struk** transaksi.
- Portal agen: **transaksi pulsa/produk digital Digiflazz** (UI kategori→brand→nominal, status update via webhook Digiflazz).
- Admin: kelola agen, **top-up saldo**, **harga khusus** per agen, laporan agen.
- Admin: dashboard Digiflazz (sync produk, cek transaksi, webhook).

### Portal pelanggan (self-service)
- Halaman informasi: **syarat & ketentuan**, **privasi**, **tentang**, **kontak**.
- **Cek tagihan** tanpa login (nomor/ID sesuai alur di aplikasi).
- **Registrasi** pelanggan baru (online); login; opsi **login OTP** bila diaktifkan di pengaturan.
- **Dashboard**: status layanan, tagihan, pembayaran; **grafik/trafik PPPoE** untuk akun sendiri.
- Ubah **SSID / password Wi‑Fi**, **reboot** CPE, ubah identitas/tag perangkat (sesuai kebijakan yang diaktifkan).
- **Beli voucher** (publik/halaman voucher) dengan alur pembayaran.
- Buat **tiket** keluhan ke provider.

### Portal teknisi
- Ringkasan tugas, **pool** tiket, **riwayat** penanganan.
- **Peta jaringan** (lihat bagian peta).
- **Monitoring** sistem.
- **Input pelanggan baru** dari lapangan (dengan bantuan API MikroTik & ODP/port).
- Akses ringkas ke **perangkat GenieACS** (detail, SSID, password, reboot) untuk pelanggan yang ditangani.

### Otomatisasi terjadwal (cron)
- Tanggal **1 jam 00:01**: generate **tagihan bulanan**.
- Setiap hari **jam 02:00**: **isolir otomatis** pelanggan aktif yang lewat jatuh tempo/isolir (sesuai hari & flag per pelanggan).
- **Jam 09:00**: pengingat tagihan via **WhatsApp** (H-1 dari hari isolir, jika fitur diaktifkan).
- **00:00 & 06:00**: **jam kalong** — ganti profil PPPoE malam/siang untuk paket yang mengaktifkannya.
- Setiap **10 menit**: **sinkron pemakaian data** dari sesi **PPPoE aktif** di MikroTik (jika tracking diaktifkan).
- Setiap **jam**: pengecekan **FUP** dan penurunan profil bila kuota habis.

### Backup & pemeliharaan
- **Backup & restore** database dari panel admin; pembersihan file backup lama.
- **Update GitHub** dari [Calleb635/billing-rtrw](https://github.com/Calleb635/billing-rtrw/tree/main) cabang `main` melalui panel admin.

### Bahasa antarmuka (i18n)
- Pilihan bahasa lewat **query `?lang=`**, sesi, atau pintasan **`/lang/:lang`**; berkas teks di folder `locales/`.

---

## Ringkasan tech stack

- **Runtime**: Node.js **24.x**
- **Backend**: Express.js
- **Database**: SQLite lewat **better-sqlite3** (file utama: `database/billing.db` — dibuat/dimigrasi otomatis saat pertama jalan)
- **Tampilan**: EJS, Bootstrap 5, Bootstrap Icons
- **Peta**: Leaflet + tile OpenStreetMap / satelit (Google hybrid) di panel admin & teknisi
- **Integrasi**: GenieACS REST API, MikroTik RouterOS API, SNMP (`net-snmp`) untuk OLT, Baileys (WhatsApp), bot Telegram (opsional), gateway pembayaran (sesuai konfigurasi), parsing spreadsheet (**xlsx**) untuk impor data

---

## Instalasi

### Ubuntu Server 22.04 baru

Gunakan satu akun Linux untuk instalasi dan pengelolaan PM2. Instal Git terlebih dahulu. Jika masuk sebagai root, jalankan perintah berikut langsung. Untuk akun biasa, gunakan `sudo` pada kedua perintah `apt-get`.

```bash
apt-get update && apt-get install -y git
git clone --branch main https://github.com/Calleb635/billing-rtrw.git &&
cd billing-rtrw
```

Sebelum menyalakan layanan, sesuaikan `settings.json` untuk server ini, termasuk identitas perusahaan, akun admin serta alamat dan akun MikroTik tujuan. Kemudian jalankan:

```bash
bash install.sh
```

Installer memasang Node.js 24, dependensi dan PM2, menyiapkan database billing, lalu membaca tabel `billing_catalog`. Tunggu pesan **Billing siap**. Buka `http://IP-SERVER:3001/admin` (sesuaikan dengan port yang dicetak), masuk sebagai admin, lalu pilih **Pelanggan**.

Untuk memeriksa proses di terminal yang sama setelah installer selesai:

```bash
. "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
nvm use
pm2 status billing-rtrw
```

Untuk mengikuti error yang muncul saat membuka halaman, jalankan `pm2 logs billing-rtrw --err --lines 0`, lalu muat ulang halaman sekali. Tekan Ctrl+C untuk selesai. Untuk menjalankan billing otomatis setelah reboot, jalankan `pm2 startup` dan ikuti instruksi systemd yang ditampilkan. Installer sudah menyimpan daftar proses dengan `pm2 save`.

### Konfigurasi

1. Salin atau edit **`settings.json`** di root proyek: URL GenieACS, kredensial MikroTik, `session_secret`, kredensial admin default, gateway pembayaran, WhatsApp/Telegram, dan **`server_port`** / **`server_host`**.
2. **Penting untuk produksi**: Ganti password admin default, `session_secret`, dan API key; batasi akses file konfigurasi di server.
3. Variabel lingkungan opsional: file **`.env`** (mis. `NODE_ENV=production`) — lihat penggunaan di kode jika Anda menambah secret di `.env`.

### Menjalankan aplikasi secara manual untuk pengembangan

Gunakan perintah berikut pada checkout pengembangan terpisah dari instalasi PM2.

```bash
npm start
```

Mode pengembangan (auto-restart dengan nodemon):

```bash
npm run dev
```

Entry point aplikasi adalah **`app-customer.js`** (bukan `app.js`).

### PM2

Installer menyimpan proses bernama `billing-rtrw`. Periksa dengan `pm2 status` atau `pm2 logs billing-rtrw --lines 30 --nostream`.

---

## Instalasi VPN untuk MikroTik beda site

Gunakan panduan ini jika Ubuntu menjalankan billing di belakang MikroTik pusat yang memiliki IP publik. Router di setiap site menghubungi pusat. Untuk MikroTik RouterOS 7, pilih **WireGuard VPN** atau **L2TP / IPsec** di **Admin → Sistem → Pengaturan**, tepat di atas **Mode Multi-Router**.

### 1. Pasang pengelola VPN di Ubuntu

Masuk dengan akun Linux yang menjalankan PM2 billing. Contoh berikut menggunakan direktori instalasi `~/billing-rtrw`. Periksa bahwa `pm2 status` menampilkan proses `billing-rtrw`, lalu jalankan:

```bash
cd ~/billing-rtrw
sudo apt-get update
sudo bash scripts/install-vpn.sh "$(id -un)"
sudo systemctl is-enabled billing-vpn.service
```

Hasil `enabled` berarti layanan pemulihan VPN sudah terdaftar untuk boot berikutnya. Aktifkan tunnel melalui panel admin. Jika muncul pesan `billing-vpn.py tidak ditemukan`, perbarui checkout billing yang memuat [installer](scripts/install-vpn.sh) dan [helper](scripts/billing-vpn.py), lalu ulangi dari direktori repo.

### 2. Aktifkan VPN dan atur DST-NAT di MikroTik pusat

Isi **IP publik / domain pusat** dengan alamat yang dapat dijangkau dari site. Gunakan subnet privat /24 yang berbeda dari LAN, pool PPPoE, dan VPN lain. Kolom subnet menerima tiga oktet, misalnya `10.99.0`.

| Pilihan | Contoh subnet | Port yang diteruskan dari WAN pusat ke IP LAN Ubuntu |
|---|---|---|
| WireGuard VPN | `10.99.0` | UDP 51820 ke 51820 secara bawaan. Jika port publik berbeda, isi kedua kolom port sesuai pemetaan. |
| L2TP / IPsec | `10.99.1` | UDP 500 ke 500 dan UDP 4500 ke 4500. Biarkan UDP 1701 terlindung di dalam IPsec. |

1. Pilih protokol dan klik **Aktifkan & Simpan**. Aktivasi pertama L2TP memasang paket IPsec dan PPP dari repositori Ubuntu. Perubahan konfigurasi L2TP dapat menyambungkan ulang site yang sedang aktif.
2. Isi **IP LAN Ubuntu** (misalnya `172.16.30.30`) dan **Interface WAN** sesuai nama interface masuk di MikroTik pusat. Klik **Buat contoh DST-NAT**, periksa alamat serta port, lalu jalankan hasilnya di terminal **MikroTik pusat**.
3. Jika firewall memakai aturan drop, izinkan trafik UDP yang diteruskan itu di chain `forward` MikroTik pusat dan ke port VPN pada firewall Ubuntu. Bila port IPsec pusat sudah digunakan layanan lain, gunakan WireGuard untuk billing.

### 3. Hubungkan router site

**WireGuard.** Pada terminal MikroTik site, buat interface sekali lalu ambil public key. Jika `wg-billing` sudah dibuat untuk billing, cukup jalankan baris kedua.

```routeros
/interface wireguard add name=wg-billing
:put [/interface wireguard get [find where name="wg-billing"] public-key]
```

Di panel VPN, isi **Nama site** dan **Public key site**, lalu klik **Simpan site → Script site**. Jalankan skrip tersebut di **MikroTik site** untuk memasang peer dan IP tunnel.

**L2TP / IPsec.** Pada tab L2TP, isi **Nama site**, klik **Simpan site → Script site**, lalu jalankan skrip di **MikroTik site**. Skrip berisi kredensial dan IPsec secret khusus konfigurasi VPN. Simpan secara privat.

### 4. Uji koneksi dan hubungkan ke billing

- Klik **Segarkan** di panel VPN. Dari MikroTik site, ping IP tunnel Ubuntu yang ditampilkan panel. Dengan subnet WireGuard bawaan, contohnya `/ping 10.99.0.1 count=4`. Di Ubuntu, gunakan `sudo wg show wg-billing` untuk melihat waktu handshake terbaru.
- Pada baris site, pilih **Router / NAS → Daftarkan ke Multi-Router**, isi kredensial dan port API MikroTik, lalu klik **Hubungkan → Tes API**. Izinkan akses API dari IP tunnel billing pada router site.
- Jika site memakai RADIUS, pilih **Daftarkan NAS RADIUS otomatis**, lalu buka **Script RADIUS** dan terapkan di router site.
- Untuk memeriksa L2TP, gunakan `sudo systemctl status billing-ike billing-l2tp`. Jika aktivasi ditolak karena ada layanan IPsec atau xl2tpd lain, gunakan WireGuard atau server khusus agar tunnel yang sudah berjalan tetap tersedia.

## Komisi reseller

Untuk membuat tarif khusus, buka **Paket Internet → Komisi Reseller** pada baris paket. Masukkan rupiah per reseller, misalnya 10000 untuk A dan 5000 untuk B pada paket Up To 50 Mbps seharga Rp150.000. Simpan lalu lihat **Manajemen User → Reseller**. Tarif berlaku untuk invoice bulanan bernilai positif ketika reseller aktif dan cakupannya bulanan atau semua tagihan. Kosongkan untuk memakai tarif umum, atau isi 0 untuk meniadakan komisi paket. Tagihan sekali bayar mengikuti pengaturan umum.

Paket dicatat saat invoice dibuat. Invoice terbuka dari versi lama memakai paket pelanggan saat migrasi karena sebelumnya ID paket tidak disimpan. Reseller dan tarif mengikuti waktu pelunasan. Perubahan tarif tidak menghitung ulang riwayat yang sudah lunas. URL lama `/agent/login` mengarah ke `/reseller/login` dengan akun yang sama.

1. Masuk sebagai admin ke **Manajemen User → Reseller**. Gunakan akun agen yang sudah ada atau buat akun baru. Pilih jenis tagihan (bulanan, sekali bayar atau semua), lalu isi persentase atau nominal tetap dalam rupiah.
2. Buka **Pelanggan → Tambah** atau **Edit**. Pilih satu reseller untuk pelanggan tersebut. Pilih **Tanpa reseller** untuk melepaskan hubungan.
3. Saat pembayaran tercatat lunas, periksa **Manajemen User → Reseller → Riwayat**. Pendapatan dicatat untuk keperluan internal. Komisi pelanggan terpisah dari saldo voucher dan fee transaksi. Login tetap melalui `/reseller/login`.

Saat upgrade, cadangkan database terlebih dahulu. Daftar reseller lama digabung ke `agents` jika nama, nomor telepon (minimal tujuh angka), dan status cocok secara unik. Entri lain dipindahkan sebagai akun dengan tanda **Atur sandi untuk akses**. Periksa identitas dan tetapkan sandi sebelum dipakai login. Riwayat komisi tetap mengikuti transaksi aslinya.

Contoh: pelanggan A dari reseller Z membayar Rp90.000 setelah diskon Rp10.000. Jika komisinya 10%, Z mendapat catatan pendapatan Rp9.000. Invoice pelanggan tetap Rp90.000 dan tidak mencantumkan komisi.

- Dasar persentase adalah nominal akhir invoice, termasuk item tambahan dan diskon, dibulatkan ke rupiah terdekat. Kode unik pembayaran tidak dihitung. Nominal tetap diberikan utuh untuk tiap tagihan bernilai positif sesuai cakupan. Pilih nilai yang sesuai dengan margin paket.
- Reseller dan tarif mengikuti pengaturan saat pelunasan. Perubahan berlaku juga bagi tagihan yang belum lunas. Pembayaran lama sebelum fitur diaktifkan tidak dihitung mundur.
- Pembayaran ulang atas tagihan yang masih lunas tidak menggandakan komisi. Pembatalan pembayaran atau penghapusan tagihan (termasuk melalui penghapusan pelanggan) membatalkan komisi dan mempertahankan riwayatnya. Untuk menjaga pendapatan sebelumnya, nonaktifkan reseller atau lepas penugasannya, tanpa menghapus tagihan.
- Hanya admin yang mengelola reseller dan melihat pendapatan. Kolom Reseller di tabel Tagihan menampilkan nama saat pembayaran untuk komisi yang tercatat dan calon penerima sesuai cakupan untuk tagihan yang belum lunas.

## Update GitHub dari panel admin

1. Masuk sebagai admin lalu buka **Update GitHub** di `/admin/update`. Panel selalu memeriksa [Calleb635/billing-rtrw](https://github.com/Calleb635/billing-rtrw/tree/main) cabang `main`, terlepas dari alamat `origin` lokal.
2. Klik **Cek Versi**. Bandingkan **Versi terpasang** dengan **Versi terbaru** dan baca **Keterangan pembaruan**. Pembaruan tetap terdeteksi meski nomor versi sama. Untuk rilis baru, sesuaikan `version.txt` dan kolom `version`, `id`, serta `en` di `release-notes.json`.
3. Pilih waktu sepi. Klik **Update Sekarang** lalu konfirmasi. Panel menyiapkan dependensi bila diperlukan, membuat cadangan SQLite dan pengaturan di `backups/`, kemudian memperbarui kode secara fast-forward. PM2 menjadwalkan restart proses billing yang menjalankan panel. RADIUS dan panel mungkin berhenti sebentar.
4. Muat ulang setelah layanan siap. Pastikan status **Terbaru** dan periksa operasional RADIUS.

Instalasi perlu berupa checkout Git cabang `main`, dengan akses HTTPS ke GitHub dan izin tulis untuk akun PM2. Bila ada konflik lokal, riwayat bercabang, atau perubahan Git yang menyentuh database dan konfigurasi server, panel membatalkan update. Periksa `git status` dan cadangan sebelum melanjutkan. Update hanya dijalankan atas perintah admin.

## Uninstall total Billing RT/RW Node.js

Untuk pemasangan Ubuntu dengan `install.sh` dan PM2. **Penghapusan permanen** mencakup seluruh folder proyek, termasuk database pelanggan dan transaksi di `database/billing.db`, berkas SQLite WAL/SHM, `settings.json`, `.env`, sesi WhatsApp, unggahan, log, cadangan lokal, serta perubahan kode yang belum dikirim ke GitHub. Bila pelanggan memakai RADIUS bawaan, siapkan pengganti sebelum menghentikan billing.

### 1. Periksa akun dan folder

Masuk dengan akun Linux yang menjalankan installer. Jika dahulu memasang sebagai root, gunakan akun root. Jalankan di Bash pada terminal yang sama. Ganti baris pertama jika lokasi hasil clone berbeda.

```bash
APP_DIR="$HOME/billing-rtrw"
. "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
nvm use 24
pm2 list
pm2 describe billing-rtrw
ls -la -- "$APP_DIR"
```

Pastikan **exec cwd** sama dengan folder di atas dan **script path** berakhir dengan `app-customer.js`. Periksa juga aplikasi lain di `pm2 list` karena PM2 akan menyimpan ulang daftar aktif untuk reboot. Jika proses tidak ditemukan, cek akun Linux dan `PM2_HOME` sebelum melanjutkan. Jangan jalankan blok penghapusan pada folder bersama.

### 2. Hapus proses, folder dan database

Salin seluruh blok ke terminal interaktif. Ketik **HAPUS BILLING** untuk menyetujui. Selanjutnya ketik **ya** untuk menyimpan arsip privat di luar proyek atau **tidak** untuk menghapus tanpa cadangan. Arsip berisi data sensitif. Jika pembuatan arsip gagal, proses tetap berhenti dan folder dipertahankan.

```bash
bash -s -- "$APP_DIR" <<'UNINSTALL'
set -euo pipefail
app=$(realpath -e -- "$1")
[[ -n "$1" && ! -L "$1" && "$app" != / && "$app" != "$(realpath "$HOME")" &&
   -f "$app/app-customer.js" && -f "$app/ecosystem.config.js" &&
   -f "$app/config/database.js" && -d "$app/database" && ! -L "$app/database" ]] ||
  { echo "Folder instalasi tidak sesuai. Dibatalkan."; exit 1; }
[[ "$(realpath "$HOME")/" != "$app/"* ]] || exit 1
mounts=$(findmnt -rn -o TARGET)
while IFS= read -r target; do
  if [[ "$target" == "$app" || "$target" == "$app/"* ]]; then
    echo "Periksa volume terpasang di dalam proyek."; exit 1
  fi
done <<<"$mounts"
id=$(pm2 jlist | node -e '
  const all = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const found = all.filter(p => p.name === "billing-rtrw");
  const dir = process.argv[1];
  const env = found[0]?.pm2_env;
  const shared = all.some(p => p !== found[0] &&
    [p.pm2_env.pm_cwd, p.pm2_env.pm_exec_path].some(v => v === dir || v?.startsWith(dir + "/")));
  if (shared || found.length !== 1 || env?.pm_cwd !== dir ||
      env.pm_exec_path !== dir + "/app-customer.js" ||
      !Number.isInteger(found[0].pm_id)) {
    console.error("Folder PM2 dipakai bersama atau lokasi tidak cocok. Dibatalkan."); process.exit(1);
  }
  console.log(found[0].pm_id);
' "$app")
echo "Akan menghapus billing-rtrw (PM2 ID $id) dan seluruh isi $app"
read -r -p "Ketik HAPUS BILLING untuk melanjutkan: " confirm </dev/tty
[[ "$confirm" == "HAPUS BILLING" ]] || { echo "Dibatalkan."; exit 1; }
read -r -p "Buat cadangan terlebih dahulu? (ya/tidak) " backup </dev/tty
[[ "$backup" == ya || "$backup" == tidak ]] || exit 1
cd "$HOME"
pm2 stop "$id"
if [[ "$backup" == ya ]]; then
  umask 077
  archive=$(mktemp "$HOME/backup-billing-rtrw-XXXXXXXX.tar.gz")
  tar -czf "$archive" -C "$app" .
  tar -tzf "$archive" >/dev/null
  echo "Cadangan tersimpan di $archive"
fi
pm2 delete "$id"
pm2 save --force
rm -rf --one-file-system -- "$app"
[[ ! -e "$app" ]]
echo "Folder billing dan database telah dihapus."
UNINSTALL
```

### 3. Bersihkan log dan verifikasi

Setelah penghapusan berhasil, hapus dua log standar billing jika tidak diperlukan. Periksa lokasi khusus dan log rotasi melalui informasi yang dicatat pada langkah pertama.

```bash
cd "$HOME"
logs="${PM2_HOME:-$HOME/.pm2}/logs"
rm -f -- "$logs/billing-rtrw-out.log" "$logs/billing-rtrw-error.log"
pm2 list
test -n "$APP_DIR" && test ! -e "$APP_DIR" && echo "Folder billing sudah terhapus"
```

Pastikan `billing-rtrw` tidak muncul lagi. Opsi `--force` menyimpan daftar kosong bila billing adalah aplikasi terakhir. Node.js, NVM, PM2, layanan startup PM2, aplikasi lain, dan konfigurasi MikroTik tetap dipertahankan. Jangan hapus seluruh `~/.pm2`. Cadangan di luar proyek, salinan lama daftar proses PM2, dan data di lokasi khusus perlu ditinjau terpisah.

---

## Built-in ACS (TR-069)

Aplikasi ini dilengkapi dengan **Built-in ACS (Auto Configuration Server)** internal berbasis protokol TR-069/CWMP. Fitur ini memungkinkan aplikasi mengelola perangkat ONU/CPE secara langsung tanpa memerlukan server GenieACS eksternal (sangat menghemat resource server/VPS Anda).

### Fitur & Keuntungan:
- **Lightweight / Ringan**: Berjalan langsung di dalam proses Node.js aplikasi billing (tidak perlu MongoDB/Redis/GenieACS terpisah).
- **Kompatibilitas Luas**: Mendukung monitoring redaman (RX Power/Optical Signal), ganti SSID/password Wi-Fi, reboot, serta provision WAN untuk berbagai macam brand ONU di pasaran (termasuk ZTE, Huawei, FiberHome, VSOL, C-Data, China Mobile, China Telecom, China Unicom, dll).
- **Pengambilan Otomatis**: Otomatis mendeteksi detail perangkat saat bootstrap.

### Konfigurasi di Aplikasi:
Pastikan parameter berikut sudah diset ke `true` di file `settings.json`:
```json
"use_builtin_acs": true
```

### Konfigurasi TR-069 di ONU (CPE):
Pada halaman admin panel ONU Anda, arahkan konfigurasi TR-069 ke URL built-in ACS:

* **ACS URL**: `http://[IP-SERVER-BILLING]:[PORT-BILLING]/acs`
  * *Contoh*: `http://192.168.1.100:3001/acs` *(Sesuaikan IP dengan IP server Anda dan port dengan `server_port` di `settings.json`)*
* **ACS Username**: *(Bisa dikosongkan atau diisi sembarang)*
* **ACS Password**: *(Bisa dikosongkan atau diisi sembarang)*
* **Periodic Inform**: `Enable` (Aktifkan)
* **Periodic Inform Interval**: `300` atau `600` detik (disarankan 5 - 10 menit)
* **Connection Request Username**: *(Bisa dikosongkan / dibaca otomatis oleh sistem)*
* **Connection Request Password**: *(Bisa dikosongkan / dibaca otomatis oleh sistem)*

---

## Halaman isolir

Proses billing juga menyajikan halaman isolir melalui HTTP. Jika billing berjalan di port 3001, buka `http://IP-SERVER:3002/` untuk melihat halaman isolir. Port ini bisa diganti melalui `ISOLIR_PORT` di `.env`. Restart proses billing setelah mengganti port.

Tampilan berasal dari `isolir-page/error.html`. Simpan gambar dan CSS lokal di dalam direktori yang sama sesuai path pada HTML. File disajikan sebagai HTML statis. Variabel template khusus RouterOS perlu diganti dengan teks atau URL yang sesuai jika menyalin halaman dari MikroTik.

Identitas dan total tagihan belum lunas diambil dari database berdasarkan alamat sumber dan sesi PPPoE/Hotspot aktif atau IP statis pelanggan. Pertahankan IP sumber pelanggan pada jalur ke port isolir (tanpa masquerade atau reverse proxy). Jika identitas tidak dapat dipastikan, halaman menampilkan pemberitahuan umum.

Setelah mengatur IP server pada app_url dan port isolir, terapkan kembali Setup Firewall pada setiap router. Aturan HTTP untuk LIST_ISOLIR memakai port isolir. Untuk pelanggan RADIUS gunakan mode isolir yang mengizinkan sesi dengan profil/pool isolir. Pengalihan berlaku saat pelanggan membuat koneksi HTTP baru.

Agar pelanggan terisolir melihat halaman ini, arahkan trafik HTTP dari pool isolir di MikroTik ke alamat server dan port isolir. Pastikan pelanggan di pool tersebut dapat menjangkau port tujuan.

## Akses portal (setelah server jalan)

Port mengikuti **`server_port`** di `settings.json` (default **3001**). Ganti `[IP-SERVER]` dengan IP atau hostname mesin Anda.

| Portal | URL contoh |
|--------|------------|
| Beranda | `http://[IP-SERVER]:3001/` → mengarah ke login pelanggan |
| Pelanggan | `http://[IP-SERVER]:3001/customer/login` (alias singkat: `/login`) |
| Admin | `http://[IP-SERVER]:3001/admin/login` |
| Teknisi | `http://[IP-SERVER]:3001/tech/login` |
| Reseller | `http://[IP-SERVER]:3001/reseller/login` |
| Kolektor | `http://[IP-SERVER]:3001/collector/login` |
| Health check | `http://[IP-SERVER]:3001/health` |
| **Download APK Android** | `http://[IP-SERVER]:3001/downloads/billing-nusantara.apk` |

Kredensial admin **awal** biasanya sesuai `admin_username` / `admin_password` di `settings.json` (contoh bawaan sering `admin` / `admin123`) — **wajib diganti** sebelum dipakai publik.

---

## 📱 Aplikasi Android Native (APK)

Aplikasi Android resmi **Billing Nusantara** adalah aplikasi native multifungsi untuk semua peran (**Pelanggan**, **Agen Mitra**, **Teknisi Lapangan**, **Kolektor**, dan **Admin**) yang terhubung langsung ke backend server billing ini.

### Tanda tangan tetap dan pembaruan Billing Nusantara

Versi 1.2.14-debug memakai identitas aplikasi uji. Setelah rilis permanen pertama tersedia, pasang aplikasi baru di samping aplikasi lama, masukkan kembali alamat server dan login. Periksa akun lalu aktifkan kembali izin yang diperlukan. Jika admin memakai pembaca notifikasi pembayaran, gunakan hanya satu aplikasi untuk layanan itu. Data lokal dan izin aplikasi uji tidak berpindah otomatis.

#### Aktivasi pertama oleh pemilik repositori

1. Buat sandi acak khusus 48 karakter huruf dan angka dengan pengelola sandi. Simpan cadangan sandi di tempat aman. Tambahkan sebagai [Repository secret](https://github.com/Calleb635/billing-rtrw/settings/secrets/actions/new) bernama `BILLING_SIGNING_PASSWORD`. Jangan menyalin sandi ke chat, berkas konfigurasi billing, atau Git.
2. Buka [Rilis Billing Nusantara](https://github.com/Calleb635/billing-rtrw/actions/workflows/android-release.yml), klik **Run workflow**, pilih **main**, centang **Aktivasi pertama**, lalu jalankan. Langkah ini menyetujui penyimpanan cadangan PKCS12 yang dienkripsi lagi dengan GPG AES-256 pada cabang publik `nusantara-key-vault`. Siapa pun dapat mengunduh berkas terenkripsi sehingga sandi wajib acak, panjang dan unik. Workflow membutuhkan izin menulis ke main dan cabang cadangan.
3. Setelah berhasil, unduh [nusantara.p12.gpg](https://github.com/Calleb635/billing-rtrw/raw/nusantara-key-vault/nusantara.p12.gpg) dan simpan salinan offline terpisah dari sandi. Simpan juga sidik jari sertifikat dari `android-app/release.sha256`. Jangan hapus cabang cadangan, jangan gabungkan ke main dan jangan ganti secret tanpa prosedur migrasi kunci.
4. Perbarui server dari main lewat Update GitHub. Bagikan `/downloads/billing-nusantara.apk` setelah versi baru terlihat di `/api/customer/app/version`. Gunakan HTTPS untuk distribusi.

#### Rilis berikutnya

Naikkan `versionCode` dan `versionName` di `android-app/app/build.gradle.kts` lalu gabungkan ke main. Workflow membangun APK rilis, memeriksa ID aplikasi `com.masnetwork.billingnusantara`, memastikan kode versi meningkat dan mencocokkan sertifikat dengan rilis sebelumnya. APK, checksum unduhan dan informasi versi API diperbarui dalam satu commit. Jangan menerbitkan hasil build debug. Pengguna tetap perlu menyetujui pemasangan pembaruan Android.

Jika kunci hilang atau sertifikat tidak cocok, hentikan rilis dan pulihkan cadangan asli beserta sandinya. Membuat kunci baru tidak memulihkan akses pembaruan aplikasi yang sudah terpasang. Batasi hak tulis dan tinjau perubahan workflow karena pihak yang bisa menjalankan kode dengan secret berpotensi menandatangani APK.

### 📥 Download File APK
1. **Langsung dari Web Server**:
   Akses link berikut melalui browser di smartphone Anda:
   ```text
   http://[IP-SERVER]:3001/downloads/billing-nusantara.apk
   ```
   *(Ganti `[IP-SERVER]` dan `3001` sesuai IP/Domain dan Port server billing Anda)*.
2. **File Lokal di Repository**:
   File APK tersedia di `public/downloads/billing-nusantara.apk`.

---

### ⚙️ Cara Mengganti Server URL di Aplikasi Android:

Agar aplikasi Android dapat terhubung ke server billing Anda (lokal IP, VPN, atau domain publik):

#### Cara 1: Melalui Halaman Login (Sebelum Masuk)
1. Buka aplikasi **Billing Nusantara** di smartphone Android.
2. Pada layar login awal, tap tombol **⚙️ Icon Pengaturan / Server** di pojok kanan atas (atau tombol **Ganti Server**).
3. Masukkan URL server billing Anda:
   - **Format**: `http://IP-SERVER:PORT` atau `https://DOMAIN-ANDA.COM`
   - *Contoh IP Lokal*: `http://192.168.1.100:3001`
   - *Contoh IP Publik / VPS*: `http://103.150.xxx.xxx:3001`
   - *Contoh Domain*: `https://billing.myisp.net`
4. Tap tombol **💾 Simpan & Tes Koneksi**.
5. Jika server aktif dan terjangkau, aplikasi akan menampilkan pesan *Koneksi Server Berhasil* dan Anda siap login sesuai peran akun Anda.

#### Cara 2: Melalui Menu Pengaturan Setelah Login
1. Login ke aplikasi (sebagai Agen, Pelanggan, Teknisi, atau Admin).
2. Buka menu **Profil** atau **Riwayat & Pengaturan**.
3. Tap menu **⚙️ Setup Server & Printer Bluetooth**.
4. Ubah **Server Base URL** ke alamat server yang baru, lalu tap **Simpan**.

#### 🖨️ Pengaturan Printer Thermal Bluetooth (58mm / 80mm):
Di menu **Setup Server & Printer Bluetooth**, Anda juga dapat menghubungkan printer thermal Bluetooth untuk cetak struk voucher hotspot, struk token/pulsa PPOB, dan bukti pelunasan tagihan secara nirkabel.

---

## Catatan platform

- **Linux (Ubuntu / Armbian)**: pola di atas langsung dipakai.
- **Windows**: sama (`npm install` / `npm start`); pastikan Node 24.x dan firewall mengizinkan port yang dipakai aplikasi.

---

## Troubleshooting

### RADIUS berstatus Stopped

RADIUS bawaan berada dalam proses PM2 `billing-rtrw`. Instalasi baru memakai pengaturan Nonaktif. Periksa IP dan kredensial MikroTik serta gunakan secret privat yang sama di kedua sisi sebelum memilih **Aktif** dan **Simpan Konfigurasi RADIUS** di `/admin/radius-settings`. Restart hanya menjalankan ulang layanan yang sudah diaktifkan. Running berarti kedua port UDP sudah berhasil dibuka.

```bash
pm2 pid billing-rtrw
sudo ss -lunp | grep -E ':(1812|1813|2812|2813)\b'
pm2 logs billing-rtrw --lines 100 --nostream | grep -iE 'RADIUS|EADDRINUSE|EACCES' | tail -20
```

Jika muncul `EADDRINUSE`, cocokkan PID pemilik port dengan PID PM2. Jangan hentikan layanan lain yang mungkin masih melayani pelanggan. Jika 1812 dan 1813 sudah digunakan, pilih pasangan kosong seperti Auth 2812 dan Acct 2813. Simpan dan periksa kembali pemilik kedua port. Izinkan UDP dari IP router sesuai kebijakan jaringan. Sesuaikan port pada entri RADIUS MikroTik yang ditujukan ke billing ini setelah server siap. Lakukan uji satu pelanggan sebelum beralih. Untuk `EACCES`, periksa hak akses proses dan pilih port yang diizinkan.


### Pelanggan atau Tagihan gagal dibuka setelah restore

Jika muncul `no such column: billing_kind` atau `no such table: billing_catalog`, database lama mungkin belum dimigrasikan. Jangan hapus database, WAL, atau folder instalasi. Tidak perlu mengunggah ulang backup. Pilih waktu sepi dan hentikan transaksi selama pemulihan.

Jalankan dengan akun PM2 yang memasang aplikasi. Sesuaikan direktori jika berbeda. Blok ini menyimpan salinan SQLite konsisten dan pengaturan di luar proyek sebelum memperbarui kode.

```bash
cd ~/billing-rtrw &&
. "${NVM_DIR:-$HOME/.nvm}/nvm.sh" &&
nvm use 24 &&
(
  set -e
  umask 077
  dir=$(mktemp -d "$HOME/billing-sebelum-migrasi.XXXXXXXX")
  cp settings.json "$dir/"
  if [ -f .env ]; then cp .env "$dir/"; fi
  node -e 'const db = require("better-sqlite3")("database/billing.db", {readonly:true, fileMustExist:true}); db.backup(process.argv[1]).then(()=>db.close()).catch(e=>{console.error(e.message);process.exit(1)})' "$dir/billing.db"
  echo "Cadangan privat di $dir"
  git pull --ff-only origin main
  pm2 restart billing-rtrw
)
```

Bila Git menolak perubahan lokal, hentikan pembaruan dan periksa `git status`. Hindari reset paksa. Setelah restart, cek `pm2 status billing-rtrw` lalu buka kembali **Pelanggan** dan **Tagihan**. Migrasi startup menandai invoice lama tanpa kolom jenis sebagai bulanan. Invoice sekali bayar yang sudah memiliki jenis tetap dipertahankan.

Untuk restore berikutnya dari menu Backup, aplikasi memigrasikan salinan sementara dan memeriksa skema sebelum mengganti database aktif. Sediakan ruang untuk salinan sementara dan cadangan keselamatan. Jika validasi gagal, periksa pesan di panel dan `pm2 logs billing-rtrw --err --lines 30 --nostream`. Setelah memulihkan pengaturan, periksa alamat perangkat sebelum memulai ulang layanan.


### Error: "no such column: hotspot_username"

Jika Anda mendapat error ini di server produksi, artinya database belum memiliki kolom-kolom baru yang ditambahkan. Solusi:

**Opsi 1: Jalankan Script Fix (Recommended)**

```bash
cd /path/to/billing-rtrw
bash scripts/fix-database.sh
```

Script akan otomatis:
- Backup database
- Menambahkan kolom yang hilang
- Memberikan instruksi restart aplikasi

**Opsi 2: Restart Aplikasi**

Jika file `config/database.js` sudah ter-update, cukup restart:

```bash
pm2 restart all
# atau
npm restart
```

**Opsi 3: Manual Verification**

```bash
cd /path/to/billing-rtrw
node scripts/verify-database.js
```

Lihat dokumentasi lengkap di **`FIX_DATABASE_COLUMNS.md`**

### Login Pelanggan Lambat

Aplikasi sudah dioptimasi untuk login cepat dengan:
- Lazy loading CSS & Icons
- Parallel database queries
- Service worker caching

Jika masih lambat, periksa:
- Koneksi internet ke CDN Bootstrap
- Performa server (CPU/RAM)
- Ukuran database (vacuum jika perlu)

### Hotspot Users Lambat Ditampilkan

Optimasi yang sudah diterapkan:
- Cache 15 detik untuk hotspot users
- Batch rendering untuk dataset besar
- Map-based lookup untuk sesi aktif

Jika masih lambat:
- Kurangi jumlah user hotspot yang tidak aktif
- Upgrade RouterOS ke versi terbaru
- Pertimbangkan split router jika user > 1000
