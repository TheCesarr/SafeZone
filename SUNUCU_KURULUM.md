# SafeZone Sunucu Kurulumu ve Koruma Rehberi

Bu rehber SafeZone sunucusunu (API, sohbet, ses sinyalleri, TURN) yeni bir VPS'e güvenli şekilde kurmayı anlatır.
Kurulumun büyük kısmını [`install_safezone.sh`](install_safezone.sh) betiği kendisi yapar.

---

## 1. VPS seçimi

### Ne kadar güçlü bir sunucu lazım?

| | En az | Önerilen |
|---|---|---|
| İşlemci | 1 vCPU | 2 vCPU |
| Bellek | 2 GB | 4 GB |
| Disk | 20 GB SSD | 40 GB NVMe |
| İşletim sistemi | Ubuntu 24.04 LTS | Ubuntu 24.04 LTS |
| Trafik | 1 TB/ay | 10 TB/ay veya sınırsız |

- SafeZone'da ses ve görüntü normalde kullanıcılar arasında doğrudan akar. Sunucu yalnızca bağlantıyı kurar.
- Doğrudan bağlanamayan kullanıcıların (sıkı NAT, bazı mobil hatlar) trafiği **TURN** üzerinden, yani sunucudan geçer. Bu yüzden **trafik kotası** önemli; özellikle ekran paylaşımı çok trafik harcar.

### Satın alırken mutlaka bak

1. **DDoS koruması** pakete dahil mi? Oyun ve sohbet toplulukları en çok bu saldırıyla karşılaşır.
2. **Ubuntu 24.04** kurulabiliyor mu?
3. Kurulumda **SSH anahtarı** eklenebiliyor mu? (Aşağıda anlatılıyor.)
4. **Anlık görüntü (snapshot) veya otomatik yedek** özelliği var mı?
5. Sağlayıcının panelinde **güvenlik duvarı** var mı? (Olursa ek bir katman olur.)
6. Hesap için **iki adımlı doğrulama (2FA)** destekleniyor mu?

### Öneriler

Fiyatlar yaklaşıktır ve değişir; güncelini sağlayıcının sitesinden kontrol et.

| Sağlayıcı | Konum | Artıları | Dikkat | Yaklaşık fiyat |
|---|---|---|---|---|
| **Hetzner Cloud** (hetzner.com/cloud) | Almanya, Finlandiya | Fiyatına göre çok güçlü; temel DDoS koruması dahil; 20 TB trafik; panelde güvenlik duvarı ve snapshot; saatlik ücret | Yeni hesaplarda kimlik doğrulama isteyebilir; Türkiye'ye gecikme ~40–60 ms | Aylık ~5–10 € |
| **OVHcloud VPS** (ovhcloud.com) | Fransa, Almanya, Polonya | **Güçlü Anti-DDoS her pakette dahil**; trafik sınırsız (hız sınırlı) | Paneli biraz karışık; destek yavaş olabilir | Aylık ~6–10 € |
| **Keyubu** (keyubu.com) | Türkiye | Daha önce kullandığın firma; Türkiye'deki kullanıcılara en düşük gecikme; TL ile ödeme | DDoS koruması ve trafik kotası pakete göre değişir, satın almadan önce sor | Sitesine bak |
| **Contabo** (contabo.com) | Almanya ve diğerleri | Aynı fiyata en çok bellek ve disk | İşlemci performansı dalgalı; bazı paketlerde kurulum ücreti var | Aylık ~5–8 € |

**Önerim:**
- **Kullanıcıların çoğu Türkiye'deyse ve en düşük gecikme istiyorsan:** Türkiye'de DDoS korumalı bir VPS (ör. Keyubu). Satın almadan önce DDoS korumasını ve trafik kotasını sor.
- **Fiyat ve performans istiyorsan:** Hetzner Cloud, 2 vCPU / 4 GB paket.
- **Saldırı bekliyorsan (açık topluluk, çok kullanıcı):** OVHcloud.

> Kullanıcı verisini (hesaplar, mesajlar) yurt dışında tutmak KVKK açısından ek yükümlülük doğurabilir. Topluluk büyürse bu konuyu ayrıca değerlendir.

---

## 2. SSH anahtarı oluştur (Windows, bir kez)

Şifre yerine anahtarla giriş, sunucuya kaba kuvvetle (şifre deneyerek) girilmesini imkânsız hale getirir. Bilgisayarında PowerShell'i aç:

```powershell
ssh-keygen -t ed25519 -C "safezone"
```

Sorulan yere Enter'a bas. Anahtara bir parola koymanı öneririm. Sonra açık anahtarı ekrana yazdır:

```powershell
Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub
```

Çıkan `ssh-ed25519 AAAA... safezone` satırını VPS'i oluştururken sağlayıcının **SSH Keys** alanına yapıştır.

- Sağlayıcı bunu desteklemiyorsa, sunucu açıldıktan sonra şu komutla ekle (root şifresini bir kez sorar):

```powershell
Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub | ssh root@SUNUCU_IP "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
```

> `id_ed25519` dosyası (`.pub` uzantılı olmayan) gizli anahtarındır. Kimseyle paylaşma ve yedeğini al.

---

## 3. Kurulum

> Betikler şu an `guvenlik-ptt-kilitli-kanallar` dalında. **PR main'e birleştikten sonra** aşağıdaki komutlar olduğu gibi çalışır.
> Birleştirmeden denemek istersen `git clone` komutuna `-b guvenlik-ptt-kilitli-kanallar` ekle ve betiği `BRANCH=guvenlik-ptt-kilitli-kanallar bash ...` şeklinde çalıştır.

Sunucuya bağlan ve kodu indir:

```powershell
ssh root@SUNUCU_IP
```

```bash
apt update && apt install -y git
git clone https://github.com/TheCesarr/SafeZone.git /opt/safezone
```

**Alan adın yoksa** (uygulama `http://SUNUCU_IP:8000` adresine bağlanır):

```bash
bash /opt/safezone/install_safezone.sh
```

**Alan adın varsa** (önce 5. bölümdeki DNS kaydını yap):

```bash
DOMAIN=api.alanadin.com EMAIL=eposta@adresin.com bash /opt/safezone/install_safezone.sh
```

- Betik senden **`yonetici` kullanıcısı için bir şifre** ister. Bu şifre yalnızca `sudo` komutlarında sorulur; SSH girişi anahtarla olur.
- Kurulum 3–5 dakika sürer. Sonunda uygulamanın bağlanacağı adresi yazar.

**Önemli:** Kurulumdan sonra **root ile giriş kapanır**. Mevcut oturumu kapatmadan, **yeni bir PowerShell penceresinden** girişi dene:

```powershell
ssh yonetici@SUNUCU_IP
```

Girebiliyorsan her şey yolunda. Giremiyorsan ilk pencere hâlâ açık olduğu için sorunu oradan düzeltebilirsin.

### Kontrol

Bilgisayarındaki tarayıcıdan aç: `http://SUNUCU_IP:8000/` (alan adı varsa `https://api.alanadin.com/`). Şunu görmelisin:

```
{"status":"online","server":"SafeZone-TR-1","auth_enabled":true}
```

---

## 4. Eski veritabanını taşıma (yedeğin varsa)

Eski sunucudan aldığın bir `safezone.db` (ve istersen `uploads` klasörü) varsa:

```powershell
scp safezone.db yonetici@SUNUCU_IP:/tmp/
scp -r uploads yonetici@SUNUCU_IP:/tmp/
```

```bash
ssh yonetici@SUNUCU_IP
sudo systemctl stop safezone
sudo install -o safezone -g safezone -m 600 /tmp/safezone.db /opt/safezone/SafeZone-Server/safezone.db
sudo cp -r /tmp/uploads/. /opt/safezone/SafeZone-Server/uploads/
sudo chown -R safezone:safezone /opt/safezone/SafeZone-Server/uploads
sudo systemctl start safezone
rm -rf /tmp/safezone.db /tmp/uploads
```

Yedeğin yoksa sunucu boş bir veritabanıyla başlar. Kullanıcıların yeniden kayıt olması gerekir.

---

## 5. Alan adı, HTTPS ve Cloudflare (önerilir)

HTTPS olmadan şifreler ve mesajlar ağda **açık metin** olarak gider: aynı Wi-Fi'daki biri bunları okuyabilir. Alan adı alınca HTTPS ücretsiz gelir.

1. Bir alan adı al (ör. isimtescil.net, natro.com, Cloudflare Registrar veya Namecheap'ten).
2. DNS'e bir **A kaydı** ekle: `api` → `SUNUCU_IP`.
   - Cloudflare kullanıyorsan ilk kurulumda bulutu **gri** (DNS only) bırak.
3. Betiği `DOMAIN=api.alanadin.com EMAIL=...` ile çalıştır (yeniden çalıştırmak güvenli). Sertifikayı Let's Encrypt verir ve otomatik yeniler.
4. **Cloudflare koruması istersen:**
   - Bulutu **turuncuya** çevir.
   - SSL/TLS modunu **Full (strict)** yap.
   - Betiği bir kez daha `CLOUDFLARE=1` ekleyerek çalıştır:
     ```bash
     DOMAIN=api.alanadin.com EMAIL=... CLOUDFLARE=1 bash /opt/safezone/install_safezone.sh
     ```
   - Cloudflare web ve WebSocket trafiğine gelen saldırıları emer. TURN ise sunucu IP'siyle çalışır, Cloudflare'den geçmez. Bu yüzden VPS'in kendi DDoS koruması yine önemli.

Alan adına geçince uygulamanın da güncellenmesi gerekir (6. bölüm). Ayrıca uygulamadaki **"tüm sertifikaları kabul et"** ayarı kaldırılmalı; yoksa HTTPS'in koruması boşa gider.

---

## 6. Uygulamayı yeni sunucuya bağlama

Uygulama hangi sunucuya bağlanacağını `SafeZone-Web/electron/server-config.json` dosyasından okur. Kurulumun sonunda betik doğru değerleri yazdırır:

| Durum | `serverHost` | `serverPort` | `useHttps` |
|---|---|---|---|
| Alan adı yok | `SUNUCU_IP` | `8000` | `false` |
| Alan adı var | `api.alanadin.com` | `443` | `true` |

Bu değişiklikten sonra yeni bir istemci sürümü yayınlanır (`npm run release:client`). Kullanıcılara otomatik güncelleme ile ulaşır.

> Eski sürümü kullananlar eski IP'ye bağlanmaya çalışacağı için **ilk sürümü elle indirmeleri** gerekebilir (indirme sitesinden).
> Alan adına geçtikten sonra IP değişse bile uygulamayı güncellemen gerekmez, yalnızca DNS kaydını değiştirirsin.

---

## 7. Güncelleme

Yeni kodu GitHub'a gönderdikten sonra:

```powershell
ssh yonetici@SUNUCU_IP
```

```bash
sudo bash /opt/safezone/update_safezone.sh
```

Betik önce yedek alır, sonra kodu çeker ve servisi yeniden başlatır. Servis ayağa kalkmazsa hata kayıtlarını ve geri alma komutunu gösterir.

**Sıra önemli:** Önce sunucuyu güncelle, sonra yeni istemci sürümünü yayınla.

**Yeni istemci sürümü yayınlamak:** `SafeZone-Web/package.json` içindeki `version` değerini artır (ör. 1.9.30), commit'le ve etiketi gönder:

```powershell
git tag v1.9.30
```

```powershell
git push origin v1.9.30
```

GitHub Actions ("Sürüm yayınla") iki kurulum dosyasını derleyip GitHub Releases'a yükler. Sitedeki indirme butonu ve uygulamaların otomatik güncellemesi oradan alır. Etiket ile `package.json` sürümü farklıysa derleme başlamadan durur.

### E-postayla şifre sıfırlama (isteğe bağlı)

Ayarlanmazsa kullanıcılar şifrelerini yalnızca 4 haneli kurtarma PIN'iyle sıfırlayabilir. E-posta açılınca giriş ekranındaki "Şifremi Unuttum" bölümünde **E-posta ile** seçeneği kendiliğinden belirir.

Bir e-posta gönderim hizmeti gerekir. Ücretsiz seçeneklerden birinde hesap aç: Brevo (günde 300 e-posta), Resend veya alan adının kendi e-posta hizmeti. Hizmetin verdiği SMTP bilgilerini sunucudaki `.env` dosyasına ekle:

```bash
sudo nano /opt/safezone/SafeZone-Server/.env
```

```ini
SMTP_HOST=smtp.saglayici.com
SMTP_PORT=587
SMTP_SECURITY=starttls
SMTP_USER=kullanici-adi
SMTP_PASSWORD=uygulama-sifresi
SMTP_FROM=SafeZone <no-reply@alanadin.com>
```

```bash
sudo systemctl restart safezone
```

- 465 numaralı port kullanan sağlayıcılarda `SMTP_SECURITY=ssl` yaz.
- Gönderen adresin alan adı için sağlayıcının gösterdiği **SPF** ve **DKIM** kayıtlarını DNS'e ekle. Eklemezsen e-postalar gereksiz klasörüne düşer.
- Gmail'in kendi SMTP'si de çalışır (2 adımlı doğrulama açıkken "uygulama şifresi" ile), ancak günlük sınırı düşüktür.
- Kod 15 dakika geçerlidir, 5 deneme hakkı vardır ve tek kullanımlıktır. Hesapta iki adımlı doğrulama açıksa o kod da istenir.

---

## 8. Koruma kontrol listesi

### Betiğin kendisi yaptıkları

- [x] Root girişi ve şifreyle SSH girişi kapalı; yalnızca anahtarla giriş (anahtar eklendiyse).
- [x] SSH'e kaba kuvvet denemeleri **fail2ban** ile 1 saat engellenir; `ufw limit` ile yavaşlatılır.
- [x] Güvenlik duvarı: yalnızca aşağıdaki portlar açık, gerisi kapalı.
- [x] Güvenlik güncellemeleri her gün kendiliğinden kurulur.
- [x] SafeZone **root olarak değil**, yetkisiz `safezone` kullanıcısıyla ve kum havuzunda (systemd sandbox) çalışır. Biri servisi ele geçirse bile sistemi değiştiremez.
- [x] API dışarıya doğrudan açık değil; önünde **nginx** var:
  - IP başına istek ve bağlantı sınırı var; aşan IP 10 dakika engellenir.
  - 12 MB'tan büyük istekler reddedilir.
  - Yavaş bağlantı (slowloris) saldırılarına karşı zaman aşımları var.
- [x] Yüklenen dosyalar tarayıcıda kod olarak çalıştırılamaz (sandbox başlığı).
- [x] Giriş ve kayıt denemelerindeki sınırlar gerçek kullanıcı IP'sine göre işler (proxy başlıkları).
- [x] TURN iç ağa ve sunucunun kendisine aktarım yapamaz; kısa ömürlü şifre kullanır.
- [x] Her gece 04:00'te veritabanı, `.env` ve yüklemeler yedeklenir (14 gün tutulur; yüklemeler 3 gün).

### Açık portlar

| Port | Ne için |
|---|---|
| 22/tcp | SSH |
| 8000/tcp | API (alan adı yoksa) |
| 80/tcp, 443/tcp | API (alan adı varsa) |
| 3478/udp, 3478/tcp | TURN |
| 49160–49260/udp | TURN ses aktarımı |

Sağlayıcının panelinde güvenlik duvarı varsa aynı portları orada da aç, gerisini kapat.

### Senin yapman gerekenler

- [ ] **İki adımlı doğrulamayı (2FA) aç:** VPS sağlayıcısı, GitHub, alan adı firması, Cloudflare ve bunlara bağlı e-posta hesabında. Bu hesaplardan biri ele geçirilirse sunucu da ele geçirilmiş olur.
- [ ] **SSH gizli anahtarını** (`id_ed25519`) güvenli bir yerde yedekle. Kaybedersen sağlayıcının panelindeki konsoldan girmen gerekir.
- [ ] **Sunucu dışı yedek al:**
  - Sağlayıcının otomatik yedek veya snapshot özelliğini aç.
  - Ara sıra son yedeği bilgisayarına indir:
    ```powershell
    scp "yonetici@SUNUCU_IP:/var/backups/safezone/safezone-*.db.gz" .
    ```
- [ ] **Kesinti bildirimi kur:** Ör. UptimeRobot (uptimerobot.com, ücretsiz). `http://SUNUCU_IP:8000/` adresini 5 dakikada bir kontrol eder, kapanırsa e-posta atar.
- [ ] **`GH_TOKEN`'ı yalnızca SafeZone deposuna yetkili** ve son kullanma tarihli oluştur (GitHub → Settings → Developer settings → Fine-grained tokens). Kimseyle paylaşma, depoya koyma.
- [ ] **`.env` dosyasını** (`/opt/safezone/SafeZone-Server/.env`) asla paylaşma ve depoya ekleme; gizli anahtarlar orada.
- [ ] **Alan adı alınca HTTPS'e geç** (5. bölüm). Uygulamadaki "tüm sertifikaları kabul et" ayarını da kaldır.
- [ ] Ayda bir `sudo apt update && sudo apt upgrade` ile çekirdek güncellemelerini kur ve `sudo reboot` yap. Otomatik güncellemeler yeniden başlatma yapmaz.

---

## 9. Sorun giderme

| Ne | Komut |
|---|---|
| Servis durumu | `sudo systemctl status safezone` |
| Canlı kayıtlar | `sudo journalctl -u safezone -f` |
| Servisi yeniden başlat | `sudo systemctl restart safezone` |
| nginx hataları | `sudo tail -f /var/log/nginx/error.log` |
| Engellenen IP'ler | `sudo fail2ban-client status sshd` |
| Bir IP'nin engelini kaldır | `sudo fail2ban-client unban 1.2.3.4` |
| Güvenlik duvarı | `sudo ufw status verbose` |
| TURN durumu | `sudo systemctl status coturn` |
| Elle yedek al | `sudo safezone-backup` |
| Yedekler | `sudo ls -lh /var/backups/safezone` |
| Yedekten geri dön | `sudo safezone-restore` |
| Sertifika durumu | `sudo certbot certificates` |

**Yedekten geri dönme:**

```bash
sudo safezone-restore                      # son yedekleri listeler
sudo safezone-restore /var/backups/safezone/safezone-TARIH.db.gz
sudo safezone-restore /var/backups/safezone/safezone-TARIH.db.gz --uploads   # yüklenen dosyalar da
```

Komut yedeği önce kontrol eder (bozuksa hiçbir şeye dokunmaz), sunucuyu durdurur, mevcut veritabanını
`SafeZone-Server/geri-yukleme-oncesi-TARIH/` klasörüne taşır, yedeği yerine koyar ve sunucuyu yeniden başlatır.
Her şeyin yolunda olduğunu görünce o klasörü silebilirsin. Dosya yedekleri yalnızca son 3 gün için tutulur.

> **Elle yapacaksan:** `safezone.db`'nin yanındaki `safezone.db-wal` ve `safezone.db-shm` dosyalarını da kaldır.
> Sunucu düzgün kapanmadıysa bunlar eski veriyi taşır ve geri yüklenen dosyanın üstüne uygulanıp veritabanını bozar.

Yedek betiği her yedeği aldıktan sonra bütünlük kontrolünden geçirir; geçmezse yedeğin adı `BOZUK-` ile başlar ve
`systemctl status safezone-backup` hata gösterir.
