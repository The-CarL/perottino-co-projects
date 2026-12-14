#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 2 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Usage: infra/package.sh FULL_GIT_SHA OUTPUT_ZIP (output must not exist)' >&2
  exit 2
fi
app=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
root=$(git -C "$app" rev-parse --show-toplevel)
sha=$1
[[ $(git -C "$root" rev-parse --verify "${sha}^{commit}") == "$sha" ]]
[[ ! -e $2 && ! -L $2 ]]
relative=${app#"$root/"}
tmp=$(mktemp)
trap 'rm -f -- "$tmp"' EXIT
git -C "$root" archive --format=zip "$sha:$relative" index.js lib program.json public > "$tmp"
python3 - "$tmp" <<'PY'
import sys
import zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    names = archive.namelist()
    assert archive.testzip() is None
    assert {'index.js', 'program.json'} <= set(names)
    assert any(n.startswith('lib/') and not n.endswith('/') for n in names)
    assert any(n.startswith('public/') and not n.endswith('/') for n in names)
PY
(set -o noclobber; cat -- "$tmp" > "$2")
