#!/bin/bash
# Makes the key that signs the Android app, once, and gives it to GitHub's release workflow. Nothing secret is printed.
# Keep a copy of the folder it names somewhere safe: without this key, nobody who has the app can get an update.
set -euo pipefail

repo=envilabs/envi-authenticator
folder="${ENVI_SIGNING_FOLDER:-$HOME/.envi/authenticator-android}"
umask 077
mkdir -p "$folder"

if [ ! -e "$folder/key.p12" ]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  openssl rand -hex 32 | tr -d '\n' > "$folder/password"
  openssl req -x509 -newkey rsa:4096 -sha256 -days 10950 -nodes -subj "/CN=Envi Authenticator" \
    -keyout "$work/key.pem" -out "$work/cert.pem" 2> /dev/null
  openssl pkcs12 -export -name envi -inkey "$work/key.pem" -in "$work/cert.pem" -passout "file:$folder/password" -out "$work/key.p12"
  mv "$work/key.p12" "$folder/key.p12"
  echo "Made a new key in $folder"
else
  echo "Using the key in $folder"
fi

base64 < "$folder/key.p12" | tr -d '\n' | gh secret set ANDROID_KEYSTORE -R "$repo"
gh secret set ANDROID_KEYSTORE_PASSWORD -R "$repo" < "$folder/password"
echo "GitHub has it. Now back up $folder."
