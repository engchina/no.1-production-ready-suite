#!/bin/bash
set -euo pipefail
umask 077
# OL9 の root（LVM）はブートボリュームを大きくしても約 30 GB のまま。主 Compute と同じく広げる（#1984）。
# podman のイメージと /mount（paf_data）は /var/lib/containers（root）に置く。
g=/usr/libexec/oci-growfs; [ -x "$g" ] || dnf -y install oci-utils || true
if [ -x "$g" ]; then "$g" -y || true; fi
dnf -y install podman nginx firewalld openssl python3-pip policycoreutils
python3 -m venv /opt/paf-python
/opt/paf-python/bin/pip install --disable-pip-version-check 'oracledb==3.3.0'
install -d -m 0700 /etc/paf/tls /var/lib/paf
cd /etc/paf/tls
meta=http://169.254.169.254/opc/v2
private_ip=$(curl -fsS -H 'Authorization: Bearer Oracle' "$meta/vnics/" | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["privateIp"])')
# 公開 IP はメタデータから取得できないため、host.py が主 Compute と同じ照会先に問い合わせて証明書に足す。
# VM の管理者が CA を取得するときは SSH のホスト鍵を検証する。
if [[ ! -s ca.crt ]]; then
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj '/CN=PAF Local CA' \
    -addext 'basicConstraints=critical,CA:TRUE' -keyout ca.key -out ca.crt
fi
if [[ ! -s server.csr || ! -s /etc/pki/tls/private/paf.key ]]; then
  openssl req -new -newkey rsa:3072 -nodes -subj "/CN=$private_ip" -keyout /etc/pki/tls/private/paf.key -out server.csr
fi
# 実行時に public IP も追加する（IMDS は private IP だけを返す）。
cat > /etc/nginx/conf.d/paf.conf <<'NGINX'
map $http_upgrade $paf_upgrade { default upgrade; '' close; }
server {
    listen 443 ssl;
    server_name _;
    client_max_body_size 0;
    ssl_certificate /etc/pki/tls/certs/paf.crt;
    ssl_certificate_key /etc/pki/tls/private/paf.key;
    location / {
        proxy_pass https://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $paf_upgrade;
        proxy_read_timeout 600s;
        # 文書のアップロード（既定 1 MB で 413）とストリーミングの応答（溜めると遅れる）のため。
        proxy_buffering off;
        proxy_request_buffering off;
    }
}
NGINX
setsebool -P httpd_can_network_connect 1
systemctl enable --now firewalld
firewall-cmd --permanent --add-service=https
firewall-cmd --reload
cat > /etc/systemd/system/paf.service <<'UNIT'
[Unit]
Description=Oracle AI Database Private Agent Factory
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
ExecStartPre=/opt/paf-python/bin/python /usr/local/lib/paf/host.py
ExecStart=/usr/bin/podman start --attach paf
# Marketplace の stack と同じく、コンテナの起動のたびに crond を起こす（起動を待つ）。
ExecStartPost=-/bin/bash -c 'for i in $$(seq 60); do [ "$$(podman inspect -f {{.State.Running}} paf 2>/dev/null)" = true ] && exec podman exec -u 0 paf crond start; sleep 2; done'
ExecStop=/usr/bin/podman stop -t 60 paf
Restart=always
RestartSec=45
TimeoutStartSec=1800
TimeoutStopSec=90
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/paf-certificate.service <<'UNIT'
[Unit]
Description=PAF TLS 証明書の期限・IP の確認
[Service]
Type=oneshot
ExecStart=/opt/paf-python/bin/python /usr/local/lib/paf/host.py --certificates
UNIT
cat > /etc/systemd/system/paf-certificate.timer <<'UNIT'
[Unit]
Description=PAF TLS 証明書の日次更新
[Timer]
OnCalendar=daily
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now paf-certificate.timer
systemctl enable --now --no-block paf
touch /var/lib/paf/install-complete
