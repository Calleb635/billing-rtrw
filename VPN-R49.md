# VPN antar-site untuk MikroTik RouterOS 7

## Instalasi Ubuntu

Instalasi baru melalui `bash install.sh` memasang WireGuard, pengelola lokal, integrasi systemd dan izin terbatas untuk pengguna yang menjalankan PM2. Kedua tunnel awalnya nonaktif. Jika tidak memerlukan komponen VPN, gunakan `BILLING_VPN=0 bash install.sh`. Untuk upgrade dari R48, setelah memperbarui kode jalankan sekali sebagai pengguna PM2 dari direktori billing.

```bash
sudo apt-get update
sudo bash scripts/install-vpn.sh "$(id -un)"
```

Buka **Pengaturan → API Eksternal → VPN Antar-Site**, tepat di atas **Mode Multi-Router**. Gunakan HTTPS atau koneksi manajemen tepercaya. Aktifkan mode multi-router dan simpan pengaturan umum. Periksa router default sebelum mendaftarkan site pertama. Simpan perubahan VPN lewat tombol di bagian VPN.

## WireGuard

1. Pilih **WireGuard VPN**. Masukkan IP publik statis atau domain pusat tanpa protokol dan port. Pilih subnet privat /24 kosong di semua site, misalnya `10.99.0` untuk server `10.99.0.1`. Sesuaikan port publik, port Ubuntu dan keepalive. Klik **Aktifkan & Simpan**.
2. Di **Panduan DST-NAT**, masukkan IP LAN Ubuntu dan nama WAN yang benar. Misalnya, untuk IP LAN `172.16.30.30` dan WAN `ETHER1-OUT`, aturan berikut meneruskan port publik 51999 ke port internal 51820. Jangan menambahkan aturan ganda. Periksa juga firewall forward MikroTik dan input Ubuntu.
   ```routeros
   /ip firewall nat add chain=dstnat in-interface="ETHER1-OUT" dst-address-type=local protocol=udp dst-port=51999 action=dst-nat to-addresses=172.16.30.30 to-ports=51820 comment="Billing wg"
   ```
3. Buat interface di router site menggunakan perintah yang ditampilkan. Jika sudah ada, periksa pemiliknya dan ambil public key saja. Simpan nama dan public key di panel. Kunci privat site tetap di MikroTik.
4. Klik **Script site** lalu jalankan satu kali pada router site. Jika konfigurasi berubah, sesuaikan peer yang ada. Script penambahan tidak mengganti konfigurasi lama.
5. Klik **Segarkan**. Status online memakai handshake dalam 180 detik terakhir. Nilai keepalive 25 detik cocok untuk banyak koneksi dengan NAT. Trafik dibatasi ke alamat VPN billing. Jalur internet pelanggan tidak berubah.

## L2TP/IPsec

1. Pilih **L2TP / IPsec** di sebelah kanan. Gunakan subnet lain, misalnya `10.99.1`. Aktivasi pertama memasang strongSwan, xl2tpd dan PPP secara otomatis melalui APT. Gunakan server khusus jika port atau layanan IPsec digunakan sistem lain. Kernel wajib mendukung PPP, XFRM dan filter policy.
2. Teruskan UDP 500 ke 500 serta 4500 ke 4500 pada IP LAN Ubuntu dengan generator yang sama. Jangan membuka 1701 langsung ke internet. Periksa konflik dengan IPsec di router pusat. Untuk beberapa router di balik NAT publik yang sama, pilih WireGuard.
3. Masukkan nama site dan simpan. Buka **Script site**, jalankan sekali pada MikroTik, lalu segarkan status. Setiap site memiliki akun PPP berbeda. PSK IPsec dipakai bersama oleh site L2TP. Perubahan peer L2TP memulai ulang layanan L2TP sehingga sesi L2TP lain perlu tersambung kembali. Jangan membagikan script atau menyimpannya di tempat umum.

## Router dan RADIUS

Setelah tunnel online, klik **Router / NAS**. Gunakan akun API khusus dan batasi akses API pada MikroTik ke IP tunnel server. Centang NAS untuk membuat shared secret unik. Gunakan **Tes API** kemudian **Script RADIUS** hanya setelah memeriksa aturan PPP lama. Script RADIUS mengaktifkan AAA PPP dan accounting. Pastikan RADIUS billing aktif dengan UDP 1812/1813 dan firewall Ubuntu memperbolehkannya dari alamat VPN site. Jangan teruskan port API atau RADIUS dari internet.

VPN ini untuk komunikasi billing dengan router. Akses OLT dan ONU di belakang site memerlukan rute dan aturan tambahan yang tidak dipasang otomatis. Jika koneksi pusat putus, autentikasi RADIUS baru bisa gagal. Uji dengan satu site percobaan terlebih dahulu.

## Pemeliharaan

Konfigurasi VPN, PSK dan kunci ada di `/etc/billing-vpn` dengan akses root. Cadangkan terpisah secara terenkripsi bersama database billing. Restore database saja tidak memulihkan tunnel. Nonaktifkan VPN lewat panel sebelum menghapus program atau mengubah subnet. Hapus keterkaitan NAS/router hanya sesudah memindahkan pelanggan terkait. Periksa dan nonaktifkan konfigurasi di sisi site serta DST-NAT yang sudah tidak dipakai.

```bash
sudo systemctl status billing-vpn billing-ike billing-l2tp --no-pager
sudo journalctl -u billing-vpn -u billing-ike -u billing-l2tp -n 40 --no-pager
sudo wg show wg-billing
sudo ipsec status
sudo ss -lunp
```

Unit billing-vpn memulihkan tunnel yang aktif saat boot. Status oneshot hanya menunjukkan hasil pemulihan, periksa status tunnel di panel. Jangan bagikan kunci privat, PSK, sandi atau output wg showconf.
