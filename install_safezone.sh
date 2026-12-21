#!/usr/bin/env bash
# SafeZone sunucu kurulumu: yeni bir Ubuntu 22.04 / 24.04 VPS'te root olarak bir kez calistir.
# Ayrintili anlatim: SUNUCU_KURULUM.md
#
#   Alan adi olmadan (uygulama http://SUNUCU_IP:8000 adresine baglanir):
#     bash install_safezone.sh
#
#   Alan adi ile (https://api.ornek.com, Let's Encrypt sertifikasi):
#     DOMAIN=api.ornek.com EMAIL=sen@ornek.com bash install_safezone.sh
#
# Secenekler (ortam degiskeni olarak ver):
#   DOMAIN        API'nin alan adi. Bossa sunucu IP:8000 uzerinden HTTP calisir.
#   EMAIL         Let's Encrypt'in sertifika uyarilari icin e-posta (DOMAIN varsa zorunlu).
#                 DOMAIN ile calistirmak Let's Encrypt kullanim kosullarini kabul etmek demektir.
#   CLOUDFLARE=1  Alan adi Cloudflare proxy'si (turuncu bulut) arkasindaysa ziyaretcinin
#                 gercek IP'sini Cloudflare'in basligindan al.
#   ADMIN_USER    SSH ile girecegin sudo kullanicisi (varsayilan: yonetici).
#   BRANCH        Kurulacak git dali (varsayilan: main).
#   INSTALL_TURN=0  TURN (coturn) sunucusunu kurma.
#
# Tekrar calistirmak guvenlidir: var olan veritabani, .env ve TURN anahtari korunur.
#
# Yaptiklari:
#   - Sistem guncellemesi, otomatik guvenlik guncellemeleri, gerekirse swap
#   - SSH: sudo yetkili ayri kullanici, sifreyle girisi ve root girisini kapatma
#     (yalnizca SSH anahtarin varsa; yoksa seni disarida birakmamak icin dokunmaz)
#   - Guvenlik duvari (ufw): yalnizca SSH, web ve TURN portlari acik
#   - fail2ban: SSH'e kaba kuvvet denemelerini engeller
#   - SafeZone'u ayri, yetkisiz "safezone" kullanicisiyla ve kum havuzunda (systemd sandbox) calistirir
#   - nginx onde durur: istek/baglanti sinirlari, yukleme boyutu siniri, WebSocket, HTTPS
#   - Her gece 04:00'te veritabani yedegi (/var/backups/safezone)
#   - TURN (coturn): siki NAT arkasindaki kullanicilar icin ses aktarimi
#
# Not: Tum betik main() icinde: calisirken dosya degisirse (git pull) bash yarim okumaz.

set -euo pipefail

main() {
    local REPO_URL="https://github.com/TheCesarr/SafeZone.git"
    local APP_DIR="/opt/safezone"
    local SRV_DIR="$APP_DIR/SafeZone-Server"
    local SVC_USER="safezone"
    local API_PORT=8001        # uvicorn yalnizca sunucunun icinden dinler
    local PUBLIC_PORT=8000     # alan adi yoksa nginx bu portta disariya acilir
    local DOMAIN="${DOMAIN:-}"
    local EMAIL="${EMAIL:-}"
    local CLOUDFLARE="${CLOUDFLARE:-0}"
    local ADMIN_USER="${ADMIN_USER:-yonetici}"
    local BRANCH="${BRANCH:-main}"
    local INSTALL_TURN="${INSTALL_TURN:-1}"

    step() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }
    warn() { printf '\033[1;33m[!] %s\033[0m\n' "$*"; }
    die()  { printf '\033[1;31m[x] %s\033[0m\n' "$*" >&2; exit 1; }

    [ "$(id -u)" -eq 0 ] || die "Root olarak calistir: sudo bash $0"
    if [ -r /etc/os-release ]; then
        . /etc/os-release
        [ "${ID:-}" = "ubuntu" ] || warn "Bu betik Ubuntu icin yazildi (bulunan: ${ID:-bilinmiyor}). Devam ediliyor."
    fi
    if [ -n "$DOMAIN" ]; then
        [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]] \
            || die "DOMAIN gecersiz: $DOMAIN"
        [ -n "$EMAIL" ] || die "DOMAIN ile birlikte EMAIL de ver (Let's Encrypt icin)."
    fi
    [[ "$ADMIN_USER" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || die "ADMIN_USER gecersiz: $ADMIN_USER"

    local PUBLIC_IP
    PUBLIC_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}' || true)"

    # ── 1. Sistem ──────────────────────────────────────────────────────────────
    step "1/10 Sistem guncelleniyor ve paketler kuruluyor"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -y
    apt-get -o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef upgrade -y
    apt-get install -y git python3 python3-venv python3-pip ufw fail2ban python3-systemd \
        unattended-upgrades nginx sqlite3 curl ca-certificates openssl
    if [ -n "$DOMAIN" ]; then
        apt-get install -y certbot python3-certbot-nginx
    fi
    timedatectl set-timezone Europe/Istanbul 2>/dev/null || true

    # Guvenlik guncellemeleri kendiliginden kurulsun
    cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF

    # Kucuk VPS'lerde bellek yetmezse surec olmesin diye swap
    if ! swapon --show | grep -q . ; then
        local mem_mb
        mem_mb="$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)"
        if [ "$mem_mb" -lt 4000 ] && [ ! -e /swapfile ]; then
            step "Swap olusturuluyor (2 GB)"
            fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
            chmod 600 /swapfile
            mkswap /swapfile >/dev/null
            swapon /swapfile
            grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
        fi
    fi

    # ── 2. Yonetici kullanicisi ve SSH ─────────────────────────────────────────
    step "2/10 Yonetici kullanicisi ($ADMIN_USER) ve SSH"
    if ! id "$ADMIN_USER" >/dev/null 2>&1; then
        adduser --disabled-password --gecos "" "$ADMIN_USER"
    fi
    usermod -aG sudo "$ADMIN_USER"

    local ADMIN_HOME
    ADMIN_HOME="$(getent passwd "$ADMIN_USER" | cut -d: -f6)"
    local KEYS="$ADMIN_HOME/.ssh/authorized_keys"
    if [ -s /root/.ssh/authorized_keys ]; then
        install -d -m 700 -o "$ADMIN_USER" -g "$ADMIN_USER" "$ADMIN_HOME/.ssh"
        touch "$KEYS"
        cat /root/.ssh/authorized_keys "$KEYS" | grep -v '^\s*$' | sort -u > "$KEYS.tmp"
        mv "$KEYS.tmp" "$KEYS"
        chown "$ADMIN_USER:$ADMIN_USER" "$KEYS"
        chmod 600 "$KEYS"
    fi

    # sudo icin bir sifre gerekli (SSH girisi anahtarla, sudo sifreyle)
    local pw_state
    pw_state="$(passwd -S "$ADMIN_USER" | awk '{print $2}')"
    if [ "$pw_state" != "P" ]; then
        if [ -t 0 ]; then
            echo "  '$ADMIN_USER' icin bir sifre belirle (sudo komutlarinda sorulacak, SSH girisinde degil):"
            until passwd "$ADMIN_USER"; do echo "  Tekrar dene."; done
            pw_state="P"
        else
            warn "'$ADMIN_USER' kullanicisinin sifresi yok. Root olarak 'passwd $ADMIN_USER' calistir."
        fi
    fi

    if [ -s "$KEYS" ]; then
        # Root girisini yalnizca yonetici kullanicisi gercekten sudo yapabiliyorsa kapat
        local root_login="prohibit-password"
        [ "$pw_state" = "P" ] && root_login="no"
        cat > /etc/ssh/sshd_config.d/10-safezone.conf <<EOF
# SafeZone: install_safezone.sh tarafindan olusturuldu
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin $root_login
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
AllowAgentForwarding no
EOF
        if sshd -t; then
            systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || systemctl restart ssh
        else
            rm -f /etc/ssh/sshd_config.d/10-safezone.conf
            warn "SSH ayari dogrulanamadi, degisiklik geri alindi."
        fi
        if [ "$root_login" = "no" ]; then
            echo "  Bundan sonra giris: ssh $ADMIN_USER@${PUBLIC_IP:-SUNUCU_IP}  (root ile giris kapandi)"
        fi
    else
        warn "SSH anahtari bulunamadi: sifreyle giris ACIK birakildi (seni disarida birakmamak icin)."
        warn "SUNUCU_KURULUM.md'deki 'SSH anahtari' adimini yapip betigi tekrar calistir."
    fi

    # ── 3. Guvenlik duvari ─────────────────────────────────────────────────────
    step "3/10 Guvenlik duvari (ufw)"
    local SSH_PORT
    SSH_PORT="$(sshd -T 2>/dev/null | awk '/^port /{print $2; exit}' || true)"
    SSH_PORT="${SSH_PORT:-22}"
    ufw default deny incoming >/dev/null
    ufw default allow outgoing >/dev/null
    ufw limit "$SSH_PORT/tcp" >/dev/null       # dakikada 6'dan fazla deneme yapan IP'yi yavaslatir
    if [ -n "$DOMAIN" ]; then
        ufw allow 80/tcp >/dev/null
        ufw allow 443/tcp >/dev/null
        ufw delete allow "$PUBLIC_PORT/tcp" >/dev/null 2>&1 || true
    else
        ufw allow "$PUBLIC_PORT/tcp" >/dev/null
    fi
    ufw delete allow "$API_PORT/tcp" >/dev/null 2>&1 || true
    ufw --force enable >/dev/null
    ufw status verbose | sed 's/^/  /'

    # ── 4. fail2ban ────────────────────────────────────────────────────────────
    step "4/10 fail2ban"
    cat > /etc/fail2ban/jail.d/safezone.local <<'EOF'
# SafeZone: install_safezone.sh tarafindan olusturuldu
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
backend = systemd
EOF
    if [ "$CLOUDFLARE" != "1" ]; then
        # Saniyelerce istek siniri asan IP'yi bir sure engelle. Cloudflare arkasinda
        # baglanti Cloudflare'den geldigi icin bu ise yaramaz, o zaman kapali.
        cat >> /etc/fail2ban/jail.d/safezone.local <<EOF

[nginx-limit-req]
enabled  = true
port     = http,https,$PUBLIC_PORT
logpath  = /var/log/nginx/error.log
findtime = 1m
maxretry = 30
bantime  = 10m
EOF
    fi
    systemctl enable fail2ban >/dev/null 2>&1
    systemctl restart fail2ban

    # ── 5. Uygulama kullanicisi ve kod ─────────────────────────────────────────
    step "5/10 SafeZone kodu ($BRANCH dali) -> $APP_DIR"
    if ! id "$SVC_USER" >/dev/null 2>&1; then
        useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$SVC_USER"
    fi
    if [ -d "$APP_DIR/.git" ]; then
        chown -R "$SVC_USER:$SVC_USER" "$APP_DIR"
        sudo -u "$SVC_USER" -H git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
        sudo -u "$SVC_USER" -H git -C "$APP_DIR" checkout --quiet "$BRANCH"
        sudo -u "$SVC_USER" -H git -C "$APP_DIR" pull --quiet --ff-only origin "$BRANCH"
    else
        [ ! -e "$APP_DIR" ] || [ -z "$(ls -A "$APP_DIR")" ] || die "$APP_DIR bos degil ve bir git deposu degil."
        git clone --quiet --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
        chown -R "$SVC_USER:$SVC_USER" "$APP_DIR"
    fi
    chmod 750 "$APP_DIR"

    step "6/10 Python ortami"
    [ -x "$SRV_DIR/venv/bin/python" ] || sudo -u "$SVC_USER" -H python3 -m venv "$SRV_DIR/venv"
    sudo -u "$SVC_USER" -H "$SRV_DIR/venv/bin/pip" install --quiet --upgrade pip
    sudo -u "$SVC_USER" -H "$SRV_DIR/venv/bin/pip" install --quiet -r "$SRV_DIR/requirements.txt"

    # Gizli anahtarlar burada durur (JWT_SECRET ilk calismada kendiliginden uretilir)
    touch "$SRV_DIR/.env"
    chown "$SVC_USER:$SVC_USER" "$SRV_DIR/.env"
    chmod 600 "$SRV_DIR/.env"
    install -d -o "$SVC_USER" -g "$SVC_USER" -m 750 "$SRV_DIR/uploads"
    [ ! -e "$SRV_DIR/safezone.db" ] || { chown "$SVC_USER:$SVC_USER" "$SRV_DIR/safezone.db"; chmod 600 "$SRV_DIR/safezone.db"; }

    # ── 7. systemd servisi ─────────────────────────────────────────────────────
    step "7/10 systemd servisi (safezone)"
    cat > /etc/systemd/system/safezone.service <<EOF
# SafeZone: install_safezone.sh tarafindan olusturuldu
[Unit]
Description=SafeZone API
After=network-online.target
Wants=network-online.target

[Service]
User=$SVC_USER
Group=$SVC_USER
WorkingDirectory=$SRV_DIR
# Yalnizca sunucunun icinden dinler; disaridan nginx uzerinden ulasilir.
# --proxy-headers: istek sinirlari gercek ziyaretci IP'sine gore islesin (nginx'in IP'sine gore degil)
ExecStart=$SRV_DIR/venv/bin/uvicorn main:app --host 127.0.0.1 --port $API_PORT --proxy-headers --forwarded-allow-ips 127.0.0.1 --no-server-header --log-level warning
Restart=always
RestartSec=3
LimitNOFILE=65536
UMask=0027

# Kum havuzu: servis ele gecirilse bile sistemi degistiremesin
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$SRV_DIR
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
ProtectClock=true
ProtectHostname=true
RestrictSUIDSGID=true
RestrictRealtime=true
RestrictNamespaces=true
LockPersonality=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
CapabilityBoundingSet=
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl enable safezone >/dev/null 2>&1
    systemctl restart safezone

    # ── 8. nginx ───────────────────────────────────────────────────────────────
    step "8/10 nginx (onde duran koruma katmani)"
    rm -f /etc/nginx/sites-enabled/default
    cat > /etc/nginx/conf.d/safezone-common.conf <<'EOF'
# SafeZone: install_safezone.sh tarafindan olusturuldu
server_tokens off;
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
# IP basina istek ve ayni anda acik baglanti siniri. Mobil operatorlerde cok kisi ayni
# IP'yi paylastigi icin (CGNAT) sinirlar comert tutuldu.
limit_req_zone  $binary_remote_addr zone=sz_req:10m rate=30r/s;
limit_conn_zone $binary_remote_addr zone=sz_conn:10m;
limit_req_status 429;
limit_conn_status 429;
EOF

    if [ "$CLOUDFLARE" = "1" ]; then
        local cf_tmp
        cf_tmp="$(mktemp)"
        {
            echo "# Cloudflare proxy'si arkasinda gercek ziyaretci IP'si (install_safezone.sh)"
            for list in ips-v4 ips-v6; do
                curl -fsS --max-time 20 "https://www.cloudflare.com/$list" | grep -E '^[0-9a-fA-F:.]+/[0-9]+$' | sed 's/^/set_real_ip_from /; s/$/;/'
            done
            echo "real_ip_header CF-Connecting-IP;"
        } > "$cf_tmp" || die "Cloudflare IP listesi indirilemedi."
        grep -q 'set_real_ip_from [0-9]' "$cf_tmp" || die "Cloudflare IPv4 listesi eksik geldi."
        mv "$cf_tmp" /etc/nginx/conf.d/safezone-cloudflare.conf
        chmod 644 /etc/nginx/conf.d/safezone-cloudflare.conf
    else
        rm -f /etc/nginx/conf.d/safezone-cloudflare.conf
    fi

    local LISTEN SERVER_NAME
    # IPv6 olmayan VPS'lerde [::] dinlemek nginx'in acilmasini engeller
    local HAS_V6=0
    [ -f /proc/net/if_inet6 ] && HAS_V6=1
    if [ -n "$DOMAIN" ]; then
        LISTEN="listen 80;"
        [ "$HAS_V6" = "1" ] && LISTEN="$LISTEN listen [::]:80;"
        SERVER_NAME="$DOMAIN"
    else
        LISTEN="listen $PUBLIC_PORT default_server;"
        [ "$HAS_V6" = "1" ] && LISTEN="$LISTEN listen [::]:$PUBLIC_PORT default_server;"
        SERVER_NAME="_"
    fi
    # certbot sonradan bu dosyaya 443 ayarlarini ekler; tekrar calistirmada sertifika satirlarini korumak icin
    # dosya yalnizca yoksa ya da bizim olusturdugumuz ve sertifikasiz haldeyse yazilir.
    local SITE=/etc/nginx/sites-available/safezone
    if [ ! -f "$SITE" ] || ! grep -q 'managed by Certbot' "$SITE"; then
        cat > "$SITE" <<'EOF'
# SafeZone: install_safezone.sh tarafindan olusturuldu
server {
    __LISTEN__
    server_name __SERVER_NAME__;

    client_max_body_size 12m;          # sunucu 10 MB'tan buyuk dosyayi zaten reddediyor
    client_body_timeout 30s;
    client_header_timeout 15s;
    limit_conn sz_conn 100;

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;

    # Yuklenen dosyalar: tarayicida kod olarak calistirilamasin
    location /uploads/ {
        limit_req zone=sz_req burst=200 nodelay;
        add_header X-Content-Type-Options nosniff always;
        add_header Content-Security-Policy "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'" always;
        proxy_pass http://127.0.0.1:__API_PORT__;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        limit_req zone=sz_req burst=100 nodelay;
        proxy_pass http://127.0.0.1:__API_PORT__;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        # Istemcinin gonderdigi X-Forwarded-For'a guvenme: yalnizca gercek baglanti IP'si
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        # WebSocket (sohbet, ses sinyalleri)
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
EOF
        sed -i "s|__LISTEN__|$LISTEN|; s|__SERVER_NAME__|$SERVER_NAME|; s|__API_PORT__|$API_PORT|g" "$SITE"
    fi
    ln -sf "$SITE" /etc/nginx/sites-enabled/safezone
    nginx -t
    systemctl enable nginx >/dev/null 2>&1
    systemctl reload nginx || systemctl restart nginx

    if [ -n "$DOMAIN" ]; then
        step "HTTPS sertifikasi ($DOMAIN)"
        if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect; then
            echo "  Sertifika hazir; yenileme otomatik (certbot.timer)."
        else
            warn "Sertifika alinamadi. Alan adinin A kaydi bu sunucuyu (${PUBLIC_IP:-IP}) gostermeli."
            warn "DNS duzelince: certbot --nginx -d $DOMAIN -m $EMAIL --agree-tos --redirect"
        fi
    fi

    # ── 9. Gece yedegi ─────────────────────────────────────────────────────────
    step "9/10 Gunluk yedek (04:00, /var/backups/safezone)"
    cat > /usr/local/sbin/safezone-backup <<'EOF'
#!/usr/bin/env bash
# SafeZone yedegi: veritabani (tutarli kopya), .env ve yuklenen dosyalar.
set -euo pipefail
SRV_DIR="__SRV_DIR__"
DEST="${DEST:-/var/backups/safezone}"
KEEP_DAYS="${KEEP_DAYS:-14}"
UPLOAD_KEEP_DAYS="${UPLOAD_KEEP_DAYS:-3}"
# Yalnizca root ve sudo grubu (yonetici kullanicisi) okuyabilir: scp ile bilgisayarina indirebilesin diye
umask 027
mkdir -p "$DEST"
chgrp sudo "$DEST" && chmod 750 "$DEST"
ts="$(date +%Y%m%d-%H%M)"
if [ -f "$SRV_DIR/safezone.db" ]; then
    sqlite3 "$SRV_DIR/safezone.db" ".backup '$DEST/safezone-$ts.db'"
    # A backup nobody checked is a guess: fail loudly (systemd shows the unit failed)
    if [ "$(sqlite3 "$DEST/safezone-$ts.db" 'PRAGMA integrity_check;')" != "ok" ]; then
        mv "$DEST/safezone-$ts.db" "$DEST/BOZUK-safezone-$ts.db"
        echo "HATA: yedek butunluk kontrolunden gecmedi: $DEST/BOZUK-safezone-$ts.db" >&2
        exit 1
    fi
    gzip -9 "$DEST/safezone-$ts.db"
fi
[ -f "$SRV_DIR/.env" ] && cp "$SRV_DIR/.env" "$DEST/env-$ts"
[ -d "$SRV_DIR/uploads" ] && tar -czf "$DEST/uploads-$ts.tar.gz" -C "$SRV_DIR" uploads
chgrp sudo "$DEST"/*-"$ts"* 2>/dev/null || true
find "$DEST" -type f -name 'uploads-*' -mtime +"$UPLOAD_KEEP_DAYS" -delete
find "$DEST" -type f -mtime +"$KEEP_DAYS" -delete
echo "Yedek alindi: $DEST (*-$ts*)"
EOF
    sed -i "s|__SRV_DIR__|$SRV_DIR|" /usr/local/sbin/safezone-backup
    chmod 700 /usr/local/sbin/safezone-backup

    # Geri yukleme: sudo safezone-restore /var/backups/safezone/safezone-TARIH.db.gz [--uploads]
    cat > /usr/local/sbin/safezone-restore <<'RESTORE_EOF'
#!/usr/bin/env bash
# SafeZone geri yuklemesi. Yedegi once dogrular, mevcut durumu saklar, sonra degistirir.
# Veritabani WAL kipinde: sunucu duzgun kapanmadiysa kalan eski -wal/-shm dosyalari
# geri yuklenen dosyanin uzerine uygulanir ve veritabanini bozar; onlar da kenara alinir.
set -euo pipefail
SRV_DIR="__SRV_DIR__"
SVC_USER="__SVC_USER__"
SRC="${1:-}"
if [ -z "$SRC" ] || [ ! -f "$SRC" ]; then
    echo "Kullanim: sudo safezone-restore /var/backups/safezone/safezone-TARIH.db.gz [--uploads]"
    echo "Son yedekler:"; ls -1t /var/backups/safezone/safezone-*.db.gz 2>/dev/null | head -5
    exit 1
fi
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
case "$SRC" in *.gz) gunzip -c "$SRC" > "$tmp" ;; *) cp "$SRC" "$tmp" ;; esac
if [ "$(sqlite3 "$tmp" 'PRAGMA integrity_check;')" != "ok" ]; then
    echo "Yedek bozuk, hicbir sey degistirilmedi: $SRC" >&2; exit 1
fi
UPLOADS=""
if [ "${2:-}" = "--uploads" ]; then
    stamp="$(basename "$SRC" | sed -E 's/^safezone-(.*)\.db(\.gz)?$/\1/')"
    UPLOADS="$(dirname "$SRC")/uploads-$stamp.tar.gz"
    [ -f "$UPLOADS" ] || { echo "Eslesen dosya yedegi yok: $UPLOADS (yalnizca son 3 gunun dosyalari tutulur)" >&2; exit 1; }
fi
ts="$(date +%Y%m%d-%H%M%S)"
KEEP="$SRV_DIR/geri-yukleme-oncesi-$ts"
systemctl stop safezone
mkdir -p "$KEEP"
for f in safezone.db safezone.db-wal safezone.db-shm; do
    if [ -e "$SRV_DIR/$f" ]; then mv "$SRV_DIR/$f" "$KEEP/"; fi
done
install -m 600 -o "$SVC_USER" -g "$SVC_USER" "$tmp" "$SRV_DIR/safezone.db"
if [ -n "$UPLOADS" ]; then
    if [ -d "$SRV_DIR/uploads" ]; then mv "$SRV_DIR/uploads" "$KEEP/uploads"; fi
    tar -xzf "$UPLOADS" -C "$SRV_DIR"
    chown -R "$SVC_USER:$SVC_USER" "$SRV_DIR/uploads"
fi
chmod 700 "$KEEP"
systemctl start safezone
echo "Geri yuklendi: $SRC${UPLOADS:+ ve $UPLOADS}"
echo "Onceki durum burada saklandi (isin bitince silebilirsin): $KEEP"
RESTORE_EOF
    sed -i -e "s|__SRV_DIR__|$SRV_DIR|" -e "s|__SVC_USER__|$SVC_USER|" /usr/local/sbin/safezone-restore
    chmod 700 /usr/local/sbin/safezone-restore
    cat > /etc/systemd/system/safezone-backup.service <<'EOF'
[Unit]
Description=SafeZone yedegi

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/safezone-backup
EOF
    cat > /etc/systemd/system/safezone-backup.timer <<'EOF'
[Unit]
Description=SafeZone gunluk yedek

[Timer]
OnCalendar=*-*-* 04:00:00
Persistent=true
RandomizedDelaySec=10m

[Install]
WantedBy=timers.target
EOF
    systemctl daemon-reload
    systemctl enable --now safezone-backup.timer >/dev/null 2>&1

    # ── 10. TURN ───────────────────────────────────────────────────────────────
    if [ "$INSTALL_TURN" = "1" ]; then
        step "10/10 TURN (coturn)"
        SAFEZONE_DIR="$APP_DIR" bash "$APP_DIR/install_turn.sh"
    else
        step "10/10 TURN atlandi (INSTALL_TURN=0)"
    fi

    # ── Kontrol ────────────────────────────────────────────────────────────────
    step "Kontrol"
    local ok=0 i
    for i in $(seq 1 20); do
        if curl -fsS --max-time 3 "http://127.0.0.1:$API_PORT/" >/dev/null 2>&1; then ok=1; break; fi
        sleep 1
    done
    if [ "$ok" = "1" ]; then
        echo "  SafeZone API calisiyor."
    else
        warn "SafeZone API yanit vermiyor. Son kayitlar:"
        journalctl -u safezone -n 40 --no-pager || true
        exit 1
    fi

    echo
    echo "================================================================"
    echo " KURULUM TAMAMLANDI"
    echo "================================================================"
    if [ -n "$DOMAIN" ]; then
        echo " Uygulamanin baglanacagi adres:  https://$DOMAIN"
        echo " server-config.json: { \"serverHost\": \"$DOMAIN\", \"serverPort\": 443, \"useHttps\": true }"
    else
        echo " Uygulamanin baglanacagi adres:  http://${PUBLIC_IP:-SUNUCU_IP}:$PUBLIC_PORT"
        echo " server-config.json: { \"serverHost\": \"${PUBLIC_IP:-SUNUCU_IP}\", \"serverPort\": $PUBLIC_PORT, \"useHttps\": false }"
    fi
    echo " Guncelleme:  sudo bash $APP_DIR/update_safezone.sh"
    echo " Kayitlar:    sudo journalctl -u safezone -f"
    echo " Yedekler:    sudo ls -lh /var/backups/safezone"
    echo "================================================================"
}

main "$@"
