#!/usr/bin/env bash
# Usage: bash android-app/sign-apk.sh unsigned.apk release.apk encrypted.p12 expected.sha256
set -euo pipefail
umask 077
: "${BILLING_SIGNING_PASSWORD:?BILLING_SIGNING_PASSWORD belum diatur}"
[[ ${#BILLING_SIGNING_PASSWORD} -ge 32 ]] || { echo 'Gunakan minimal 32 karakter acak.' >&2; exit 1; }
unsigned=$1
output=$2
store=$3
pin=$4
if [[ ! -f "$store" ]]; then
  [[ "${INITIALIZE_KEY:-}" == yes && ! -e "$pin" ]] || { echo 'Kunci hilang. Pulihkan cadangan asli.' >&2; exit 1; }
  keytool -genkeypair -storetype PKCS12 -keystore "$store" -alias nusantara \
    -storepass:env BILLING_SIGNING_PASSWORD -keyalg RSA -keysize 4096 -validity 18263 \
    -J-Dkeystore.pkcs12.keyPbeIterationCount=600000 -J-Dkeystore.pkcs12.macIterationCount=600000 \
    -dname 'CN=Billing Nusantara, O=MasNetwork, C=ID'
fi
apksigner sign --ks "$store" --ks-type PKCS12 --ks-key-alias nusantara \
  --ks-pass env:BILLING_SIGNING_PASSWORD --out "$output" "$unsigned"
digest=$(apksigner verify --print-certs "$output" | awk '/^Signer #1 certificate SHA-256 digest:/ {print $NF}')
[[ "$digest" =~ ^[a-f0-9]{64}$ ]]
if [[ -f "$pin" ]]; then
  [[ "$digest" == "$(cat "$pin")" ]] || { echo 'Sertifikat berbeda. Rilis dibatalkan.' >&2; exit 1; }
else
  [[ "${INITIALIZE_KEY:-}" == yes ]] || exit 1
  echo "$digest" > "$pin"
fi
echo "SHA-256 sertifikat $digest"
