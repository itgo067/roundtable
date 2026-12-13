#!/usr/bin/env bash
# Egress firewall for the browser worker box (docs/browser-agent.md, «Network»).
#
# Second, kernel-level layer under the per-session egress proxy: traffic from
# the browser containers' bridge (rt-browser0, see compose.worker.yml) may only
# leave to public addresses on 80 / 443. Everything else is dropped:
# RFC 1918, CGNAT, loopback, link-local + cloud metadata, multicast / reserved,
# our own public IPs (OUR_IPS, space-separated), and SMTP (25 / 465 / 587).
#
#   sudo OUR_IPS="203.0.113.10 203.0.113.11" ./egress-firewall.sh
#
# Idempotent: it rebuilds its own chain (RT-BROWSER-EGRESS) and jumps to it
# from DOCKER-USER. Fails (and stops) on the first error.
set -euo pipefail

BRIDGE="${BRIDGE:-rt-browser0}"
CHAIN="RT-BROWSER-EGRESS"
OUR_IPS="${OUR_IPS:?set OUR_IPS to the public IPs of this deployment (API box, worker box)}"

iptables -N "$CHAIN" 2>/dev/null || iptables -F "$CHAIN"

# Replies to connections the API opened to the service stay allowed.
iptables -A "$CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN

for ip in $OUR_IPS; do
  iptables -A "$CHAIN" -d "$ip" -j DROP
done
for net in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 \
  172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.168.0.0/16 198.18.0.0/15 \
  198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4; do
  iptables -A "$CHAIN" -d "$net" -j DROP
done
iptables -A "$CHAIN" -p tcp -m multiport --dports 25,465,587 -j DROP
# DNS to the resolver, the web, nothing else.
iptables -A "$CHAIN" -p udp --dport 53 -j RETURN
iptables -A "$CHAIN" -p tcp -m multiport --dports 53,80,443 -j RETURN
iptables -A "$CHAIN" -j DROP

iptables -C DOCKER-USER -i "$BRIDGE" -j "$CHAIN" 2>/dev/null ||
  iptables -I DOCKER-USER -i "$BRIDGE" -j "$CHAIN"

# IPv6: the containers get none by default; drop anything from the bridge anyway.
if command -v ip6tables >/dev/null; then
  ip6tables -C DOCKER-USER -i "$BRIDGE" -j DROP 2>/dev/null ||
    ip6tables -I DOCKER-USER -i "$BRIDGE" -j DROP
fi

echo "egress firewall applied on $BRIDGE"
