#!/usr/bin/env bash
# SafeZone guncelleme: GitHub'a yeni kod gonderdikten sonra sunucuda calistir.
#   sudo bash /opt/safezone/update_safezone.sh
#
# Once yedek alir, sonra kodu ceker, paketleri gunceller ve servisi yeniden baslatir.
# Servis ayaga kalkmazsa son kayitlari gosterir.
# (Tum betik main() icinde: git pull bu dosyayi degistirse bile calisan kopya bozulmaz.)

set -euo pipefail

main() {
    local APP_DIR="${APP_DIR:-/opt/safezone}"
    local SRV_DIR="$APP_DIR/SafeZone-Server"
    local SVC_USER="safezone"
    local API_PORT=8001

    [ "$(id -u)" -eq 0 ] || { echo "Root olarak calistir: sudo bash $0" >&2; exit 1; }
    [ -d "$APP_DIR/.git" ] || { echo "$APP_DIR bulunamadi. Once install_safezone.sh calistirilmali." >&2; exit 1; }

    echo "==> Yedek aliniyor"
    if [ -x /usr/local/sbin/safezone-backup ]; then
        /usr/local/sbin/safezone-backup
    else
        echo "   (yedek betigi yok, atlandi)"
    fi

    echo "==> Kod cekiliyor"
    local before after
    before="$(sudo -u "$SVC_USER" -H git -C "$APP_DIR" rev-parse --short HEAD)"
    sudo -u "$SVC_USER" -H git -C "$APP_DIR" pull --ff-only
    after="$(sudo -u "$SVC_USER" -H git -C "$APP_DIR" rev-parse --short HEAD)"
    echo "   $before -> $after"

    echo "==> Python paketleri"
    sudo -u "$SVC_USER" -H "$SRV_DIR/venv/bin/pip" install --quiet -r "$SRV_DIR/requirements.txt"

    echo "==> Servis yeniden baslatiliyor"
    systemctl restart safezone

    local i
    for i in $(seq 1 20); do
        if curl -fsS --max-time 3 "http://127.0.0.1:$API_PORT/" >/dev/null 2>&1; then
            echo "GUNCELLEME TAMAMLANDI ($after)"
            return 0
        fi
        sleep 1
    done
    echo "[x] Servis yanit vermiyor. Son kayitlar:" >&2
    journalctl -u safezone -n 40 --no-pager || true
    echo "Geri almak icin: sudo -u $SVC_USER git -C $APP_DIR reset --hard $before && sudo systemctl restart safezone" >&2
    exit 1
}

main "$@"
