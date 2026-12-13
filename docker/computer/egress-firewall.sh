#!/usr/bin/env bash
# Egress firewall for the computer worker box (docs/computer.md, «Network»).
#
# Kernel-level layer under the per-user egress proxies. The computers sit on
# INTERNAL /28 bridges (no route out, no host address); the only traffic that
# leaves the box is the proxies' own, from the service's bridge
# (rt-computer0, see compose.worker.yml). That traffic may only go to public
# addresses on 80 / 443 (+ DNS). Dropped: RFC 1918, CGNAT, loopback,
# link-local + cloud metadata, multicast / reserved, our own public IPs
# (OUR_IPS, space-separated) and SMTP (25 / 465 / 587). Defense in depth:
# anything from the computers' pool (COMPUTER_SUBNET_POOL) addressed to the
# host itself is dropped too.
#
#   sudo OUR_IPS="203.0.113.10 203.0.113.11" ./egress-firewall.sh
#
# Idempotent: it rebuilds its own chain (RT-COMPUTER-EGRESS). Fails (and
# stops) on the first error.
set -euo pipefail

BRIDGE="${BRIDGE:-rt-computer0}"
CHAIN="RT-COMPUTER-EGRESS"
POOL="${COMPUTER_SUBNET_POOL:-10.213.0.0/16}"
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
iptables -A "$CHAIN" -p udp --dport 53 -j RETURN
iptables -A "$CHAIN" -p tcp -m multiport --dports 53,80,443 -j RETURN
iptables -A "$CHAIN" -j DROP

iptables -C DOCKER-USER -i "$BRIDGE" -j "$CHAIN" 2>/dev/null ||
  iptables -I DOCKER-USER -i "$BRIDGE" -j "$CHAIN"

# The computers' bridges have no host address; drop anything from the pool
# to the host anyway (sshd and friends listen on 0.0.0.0).
iptables -C INPUT -s "$POOL" -j DROP 2>/dev/null || iptables -I INPUT -s "$POOL" -j DROP

if command -v ip6tables >/dev/null; then
  ip6tables -C DOCKER-USER -i "$BRIDGE" -j DROP 2>/dev/null ||
    ip6tables -I DOCKER-USER -i "$BRIDGE" -j DROP
fi

echo "computer egress firewall applied on $BRIDGE (pool $POOL)"
