#!/bin/bash
# Makes the key that signs updates of the computer app, once, and gives it to GitHub's release workflow. Nothing secret
# is printed. Keep a copy of the folder it names somewhere safe: without this key, no installed app can update itself.
set -euo pipefail

repo=envilabs/envi-authenticator
folder="${ENVI_UPDATE_KEY_FOLDER:-$HOME/.envi/authenticator-updates}"
umask 077
mkdir -p "$folder"

if [ ! -e "$folder/key" ]; then
  openssl rand -hex 32 | tr -d '\n' > "$folder/password"
  bunx @tauri-apps/cli@2 signer generate --ci -w "$folder/key" -p "$(cat "$folder/password")" > /dev/null
  echo "Made a new key in $folder"
else
  echo "Using the key in $folder"
fi

gh secret set TAURI_SIGNING_PRIVATE_KEY -R "$repo" < "$folder/key"
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD -R "$repo" < "$folder/password"
echo "GitHub has it. Now back up $folder."
echo "The public half belongs in app/src-tauri/tauri.conf.json, at plugins.updater.pubkey:"
cat "$folder/key.pub"
echo
