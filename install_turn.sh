#!/bin/bash
# SafeZone TURN (coturn) kurulumu — VDS'te root olarak bir kez calistir:
#   bash /opt/safezone/install_turn.sh
# (install_safezone.sh bunu kendisi de cagirir)
#
# Ne yapar:
#  - coturn kurar, "use-auth-secret" modunda yapilandirir (kisa omurlu sifreler,
#    istemciye sabit sifre gomulmez)
#  - Ozel ag adreslerine (10.x, 192.168.x, 127.x ...) aktarmayi yasaklar, boylece
#    TURN sunucun ic aga kapi olarak kullanilamaz
#  - Uretilen anahtari SafeZone-Server/.env dosyasina TURN_SECRET / TURN_URLS olarak yazar
#  - Guvenlik duvarinda gerekli portlari acar (ufw varsa)
set -euo pipefail

# Yeni kurulum /opt/safezone; eski kurulum /root/SafeZone
if [ -z "${SAFEZONE_DIR:-}" ]; then
    if [ -d /opt/safezone ]; then SAFEZONE_DIR=/opt/safezone; else SAFEZONE_DIR=/root/SafeZone; fi
fi
ENV_FILE="$SAFEZONE_DIR/SafeZone-Server/.env"
TURN_PORT=3478
RELAY_MIN=49160
RELAY_MAX=49260

if [ "$(id -u)" -ne 0 ]; then
    echo "Bu script root olarak calistirilmali." >&2
    exit 1
fi

# Sunucunun disaridan gorunen IP'si. VDS NAT arkasindaysa elle ver: PUBLIC_IP=1.2.3.4 bash install_turn.sh
# (sunucunun kendi yonlendirme tablosundan okunur; ucuncu taraf servise gidilmez)
PUBLIC_IP="${PUBLIC_IP:-$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')}"
if [ -z "$PUBLIC_IP" ]; then
    echo "Disaridan gorunen IP bulunamadi. Su sekilde tekrar dene: PUBLIC_IP=1.2.3.4 bash $0" >&2
    exit 1
fi
PRIVATE_IP="$(hostname -I | awk '{print $1}')"

echo "📦 coturn kuruluyor..."
apt-get update -y
apt-get install -y coturn

# Mevcut bir anahtar varsa onu koru (script tekrar calistirilirsa istemciler bozulmasin)
SECRET=""
if [ -f "$ENV_FILE" ] && grep -q '^TURN_SECRET=' "$ENV_FILE"; then
    SECRET="$(grep '^TURN_SECRET=' "$ENV_FILE" | head -1 | cut -d= -f2-)"
fi
if [ -z "$SECRET" ]; then
    SECRET="$(openssl rand -hex 32)"
fi

EXTERNAL_IP_LINE="external-ip=$PUBLIC_IP"
if [ -n "$PRIVATE_IP" ] && [ "$PRIVATE_IP" != "$PUBLIC_IP" ]; then
    EXTERNAL_IP_LINE="external-ip=$PUBLIC_IP/$PRIVATE_IP"
fi

echo "📝 /etc/turnserver.conf yaziliyor..."
cat > /etc/turnserver.conf <<EOF
# SafeZone TURN — install_turn.sh tarafindan olusturuldu
listening-port=$TURN_PORT
fingerprint
use-auth-secret
static-auth-secret=$SECRET
realm=safezone
$EXTERNAL_IP_LINE
min-port=$RELAY_MIN
max-port=$RELAY_MAX

# Kotuye kullanimi sinirla
total-quota=200
user-quota=12
stale-nonce=600
no-multicast-peers
no-cli
no-tlsv1
no-tlsv1_1

# TURN'un ic aga / sunucunun kendisine aktarim yapmasini engelle
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.0.0.0-192.0.0.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=198.18.0.0-198.19.255.255
denied-peer-ip=224.0.0.0-255.255.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff

log-file=/var/log/turnserver.log
simple-log
EOF
chmod 640 /etc/turnserver.conf
chown root:turnserver /etc/turnserver.conf 2>/dev/null || true

# Debian/Ubuntu paketinde servis varsayilan olarak kapali gelebiliyor
if [ -f /etc/default/coturn ]; then
    sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
fi

echo "🔥 Guvenlik duvari..."
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
    ufw allow $TURN_PORT/udp
    ufw allow $TURN_PORT/tcp
    ufw allow $RELAY_MIN:$RELAY_MAX/udp
else
    echo "   ufw aktif degil; saglayicinin panelinde su portlari ac: $TURN_PORT/udp, $TURN_PORT/tcp, $RELAY_MIN-$RELAY_MAX/udp"
fi

echo "🔑 SafeZone .env guncelleniyor..."
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"
sed -i '/^TURN_SECRET=/d;/^TURN_URLS=/d' "$ENV_FILE"
{
    echo "TURN_SECRET=$SECRET"
    echo "TURN_URLS=turn:$PUBLIC_IP:$TURN_PORT?transport=udp,turn:$PUBLIC_IP:$TURN_PORT?transport=tcp"
} >> "$ENV_FILE"
# Servis ayri bir kullaniciyla calisiyorsa .env'i okuyabilmeli
if id safezone >/dev/null 2>&1; then
    chown safezone:safezone "$ENV_FILE"
fi

systemctl enable coturn
systemctl restart coturn
systemctl restart safezone || echo "   (safezone servisi yeniden baslatilamadi, elle baslat)"

echo ""
echo "✅ TURN hazir: turn:$PUBLIC_IP:$TURN_PORT (udp+tcp)"
echo "   Kontrol: systemctl status coturn --no-pager ; tail -f /var/log/turnserver.log"
