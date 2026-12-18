#!/usr/bin/env bash
# Build/publish a fixed product commit without Docker. Writes only the digest (on stdout).
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
git_root=$(git -C "$here" rev-parse --show-toplevel)
app=apps/p-9b92c0f096234e88cdd2a4577b247465
base=docker.io/library/node@sha256:987aaf3d2df4ec9686fff519d7a4f88b30843b1eed8576c14a045db49fcced96
region=us-east-1
crane=${CRANE_BIN:-crane}
inventory=${1:?Usage: publish.sh INVENTORY SHA [runtime paths...] | publish.sh INVENTORY probe}
release=${2:?Specify a 40-character SHA or probe}
shift 2
if [[ $(uname -m) != x86_64 || $($crane version) != 0.20.6 ]]; then
  echo 'Need Linux x86-64 and verified crane 0.20.6' >&2; exit 1
fi
if [[ "$release" == probe ]]; then
  sha=$(git -C "$here" rev-parse HEAD)
  release="probe-$sha"
  probe=1
else
  [[ "$release" =~ ^[0-9a-f]{40}$ && $# -gt 0 ]] || { echo 'Need full Git SHA and explicit runtime paths' >&2; exit 1; }
  sha=$release
  probe=0
fi
repo=$(python3 "$here/ironops.py" --inventory "$inventory" repository)
registry=${repo%%/*}
if digest=$(aws ecr describe-images --region "$region" --repository-name "${repo#*/}" --image-ids "imageTag=$release" --query 'imageDetails[0].imageDigest' --output text 2>/dev/null); then
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo 'Existing ECR tag lacks an image digest' >&2; exit 1; }
  printf '%s@%s\n' "$repo" "$digest"
  exit 0
fi
staging=$(mktemp -d)
trap 'rm -rf -- "$staging"' EXIT
mkdir -p "$staging/root/app" "$staging/registry" "$staging/home"
if [[ "$probe" == 1 ]]; then
  git -C "$git_root" show "$sha:$app/infra/probe.mjs" > "$staging/root/app/server.mjs"
else
  # Reject path traversal, symlinks, git submodules, credentials, and non-runtime infra/test files.
  for path in "$@"; do
    [[ "$path" =~ ^[a-zA-Z0-9_@-][a-zA-Z0-9_@./-]*$ && "$path" != *..* && "$path" != infra && "$path" != infra/* ]] || exit 1
  done
  git -C "$git_root" archive --format=tar "$sha:$app" server.mjs package.json package-lock.json "$@" > "$staging/source.tar"
  python3 - "$staging/source.tar" "$staging/root/app" <<'PY'
import re, sys, tarfile
with tarfile.open(sys.argv[1]) as tar:
    for item in tar:
        parts = item.name.rstrip('/').split('/')
        if not (item.isfile() or item.isdir()) or any(
            not p or p.startswith('.') or p == 'node_modules' or re.search(r'\.(pem|key|pfx|p12)$',p,re.I)
            for p in parts
        ):
            raise SystemExit('Unsafe file in Git runtime export')
    tar.extractall(sys.argv[2], filter='data')
PY
  # Run the exact Node/npm binaries from the pinned runtime image. Dependency scripts
  # and private registry/user config are disabled; no task credentials reach npm ci.
  mkdir "$staging/runtime"
  "$crane" export --platform linux/amd64 "$base" - | tar -xf - -C "$staging/runtime" \
    usr/local/bin/node usr/local/lib/node_modules/npm
  nodebin="$staging/runtime/usr/local/bin"
  (
    cd "$staging/root/app"
    env -i HOME="$staging/home" PATH="$nodebin:/usr/bin:/bin" LC_ALL=C TZ=UTC \
      npm_config_registry=https://registry.npmjs.org/ npm_config_fund=false npm_config_update_notifier=false \
      "$nodebin/node" "$staging/runtime/usr/local/lib/node_modules/npm/bin/npm-cli.js" \
      ci --omit=dev --ignore-scripts --no-audit --no-fund >&2
  )
fi
# Stable archive metadata; no environment files or temporary registry auth in the rootfs.
tar --sort=name --mtime=@0 --owner=1000 --group=1000 --numeric-owner --format=gnu \
  -C "$staging/root" -cf - app | gzip -n > "$staging/layer.tar.gz"
export DOCKER_CONFIG="$staging/registry"
aws ecr get-login-password --region "$region" | "$crane" auth login "$registry" --username AWS --password-stdin >&2
"$crane" append --platform linux/amd64 -b "$base" -f "$staging/layer.tar.gz" -t "$repo:$release" >&2
digest=$(aws ecr describe-images --region "$region" --repository-name "${repo#*/}" --image-ids "imageTag=$release" --query 'imageDetails[0].imageDigest' --output text)
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
printf '%s@%s\n' "$repo" "$digest"
