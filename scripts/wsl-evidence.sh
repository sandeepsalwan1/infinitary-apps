#!/bin/bash
# wsl-evidence.sh - the key that seals a WSL computer's evidence, and the
# opening of what wsl.yml sealed with it (docs/linux-packages.md, "A WSL
# computer"). It runs wherever the private key stays, with the system's own
# openssl: LibreSSL's on a Mac, OpenSSL's on Linux.
#
# usage: wsl-evidence.sh key <folder>
#        wsl-evidence.sh open <private key> <wsl-evidence artifact folder> <out folder>
#
#   key   makes <folder>/evidence-key.pem, readable by this user alone, and
#         prints its public key as one line of base64: wsl.yml's
#         `evidence_key` input
#   open  unseals evidence.tar.gz.enc with evidence.key (scripts/wsl-computer.sh,
#         `seal`) and unpacks the evidence into <out folder>
set -euo pipefail

case "${1:-}" in
  key)
    folder="${2:?usage: wsl-evidence.sh key <folder>}"
    mkdir -p "$folder"
    private="$folder/evidence-key.pem"
    [[ -e "$private" ]] && {
      echo "$private exists; a run seals for one key, so make another folder." >&2
      exit 1
    }
    (umask 077 && openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$private" 2> /dev/null)
    openssl pkey -in "$private" -pubout | openssl base64 -A
    echo
    ;;
  open)
    private="${2:?usage: wsl-evidence.sh open <private key> <artifact folder> <out folder>}"
    sealed="${3:?usage: wsl-evidence.sh open <private key> <artifact folder> <out folder>}"
    out="${4:?usage: wsl-evidence.sh open <private key> <artifact folder> <out folder>}"
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    openssl pkeyutl -decrypt -inkey "$private" -pkeyopt rsa_padding_mode:oaep \
      -in "$sealed/evidence.key" -out "$work/secret"
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 \
      -in "$sealed/evidence.tar.gz.enc" -out "$work/evidence.tar.gz" -pass "file:$work/secret"
    mkdir -p "$out"
    tar -xzf "$work/evidence.tar.gz" -C "$out"
    echo "$out"
    ;;
  *)
    echo "usage: wsl-evidence.sh key <folder> | open <private key> <artifact folder> <out folder>" >&2
    exit 2
    ;;
esac
