#!/usr/bin/env bash
# Makes the iPhone signing files on Windows (Git Bash), no Mac needed.
# Everything is written to ~/ios-signing, outside the repository.
#
#   bash scripts/ios-signing.sh csr
#       Makes a private key and a certificate request (CSR). Upload the CSR
#       to developer.apple.com when creating an "Apple Distribution"
#       certificate, then download the .cer Apple gives back.
#
#   bash scripts/ios-signing.sh p12 path/to/distribution.cer
#       Combines Apple's certificate with the private key into a .p12 with a
#       random password, and writes base64 copies ready to paste into GitHub.
#
#   bash scripts/ios-signing.sh b64 path/to/file
#       Base64 of any file (the .mobileprovision profile, the .p8 API key).
set -euo pipefail

# native Windows openssl needs C:/ style paths (cygpath is part of Git Bash)
winpath() { cygpath -m "$1" 2>/dev/null || printf "%s" "$1"; }
DIR=$(winpath "$HOME/ios-signing")
mkdir -p "$DIR"
chmod 700 "$DIR" 2>/dev/null || true

b64() { base64 -w0 "$1" 2>/dev/null || base64 "$1" | tr -d '\n'; }

case "${1:-}" in
  csr)
    if [ -f "$DIR/dist.key" ]; then
      echo "A key already exists at $DIR/dist.key - not overwriting it." >&2
      exit 1
    fi
    openssl genrsa -out "$DIR/dist.key" 2048 2>/dev/null
    # MSYS_NO_PATHCONV: stop Git Bash turning "/CN=..." into a Windows path
    if ! MSYS_NO_PATHCONV=1 openssl req -new -key "$DIR/dist.key" -out "$DIR/dist.certSigningRequest" \
      -subj "/CN=Craps iOS Distribution/C=US"; then
      rm -f "$DIR/dist.key"
      exit 1
    fi
    echo "Wrote $DIR/dist.certSigningRequest"
    echo "Upload it at developer.apple.com > Certificates > + > Apple Distribution."
    ;;
  p12)
    CER=$(winpath "${2:?give the path of the .cer you downloaded from Apple}")
    [ -f "$DIR/dist.key" ] || { echo "No key in $DIR - run: bash scripts/ios-signing.sh csr" >&2; exit 1; }
    openssl x509 -inform DER -in "$CER" -out "$DIR/dist.pem" 2>/dev/null \
      || openssl x509 -in "$CER" -out "$DIR/dist.pem"
    PASS=$(openssl rand -hex 16)
    # 3DES/SHA1 so the macOS keychain on the build machine can read it
    openssl pkcs12 -export -inkey "$DIR/dist.key" -in "$DIR/dist.pem" -out "$DIR/dist.p12" \
      -passout "pass:$PASS" -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
    printf '%s' "$PASS" > "$DIR/IOS_DIST_P12_PASSWORD.txt"
    b64 "$DIR/dist.p12" > "$DIR/IOS_DIST_P12.txt"
    echo "Wrote, ready to paste into GitHub secrets:"
    echo "  $DIR/IOS_DIST_P12.txt"
    echo "  $DIR/IOS_DIST_P12_PASSWORD.txt"
    ;;
  b64)
    F="${2:?give a file}"
    OUT="$DIR/$(basename "$F").b64.txt"
    b64 "$F" > "$OUT"
    echo "Wrote $OUT"
    ;;
  *)
    sed -n '2,17p' "$0"
    exit 1
    ;;
esac
