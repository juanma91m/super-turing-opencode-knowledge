#!/usr/bin/env bash
# New installation only. No Docker, client configuration or system trust changes.
set -euo pipefail
umask 077
[[ $# == 3 ]] || { echo 'Usage: bash prepare-tls.sh /private/new-directory IPv4 LAN-CIDR' >&2; exit 2; }
dir=$1
ip=$2
python3 -IB - "$dir" "$ip" "$3" <<'PY'
import ipaddress, os, pathlib, sys
dest = pathlib.Path(sys.argv[1])
address = ipaddress.IPv4Address(sys.argv[2])
network = ipaddress.IPv4Network(sys.argv[3])
allowed = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8")
if not any(network.subnet_of(ipaddress.IPv4Network(block)) for block in allowed):
    sys.exit("Use a private IPv4 subnet or loopback for a local test")
if address not in network or (network.prefixlen < 31 and address in (network.network_address, network.broadcast_address)):
    sys.exit("Expected a host in the selected subnet")
if not dest.is_absolute() or dest.resolve() != dest or dest.parent.stat().st_uid != os.getuid() or dest.parent.stat().st_mode & 0o077:
    sys.exit("Use a physical path under a private directory owned by the operator")
dest.mkdir(mode=0o700)
proxy = dest / "proxy"
proxy.mkdir(mode=0o700)
(proxy / "lan.acl").write_text(str(network) + "\n")
(proxy / "clients.acl").write_text("# No sync clients until explicitly admitted\n")
PY
cd "$dir"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc \
  -days 1825 -sha256 -subj '/CN=Engram private sync CA' \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout ca.key -out ca.crt
work=$(mktemp -d "$dir/.issuance.XXXXXXXX")
trap 'rm -f -- "$work/server.key" "$work/server.csr"; rmdir -- "$work"' EXIT
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc \
  -subj "/CN=$ip" -keyout "$work/server.key" -out "$work/server.csr"
openssl x509 -req -in "$work/server.csr" -CA ca.crt -CAkey ca.key \
  -days 365 -sha256 -out server.crt -extfile <(printf '%s\n' \
    "subjectAltName=IP:$ip" 'basicConstraints=critical,CA:FALSE' \
    'extendedKeyUsage=serverAuth' 'keyUsage=critical,digitalSignature')
openssl verify -CAfile ca.crt -purpose sslserver -verify_ip "$ip" server.crt
cat server.crt "$work/server.key" > proxy/server.pem
openssl x509 -in ca.crt -noout -fingerprint -sha256
