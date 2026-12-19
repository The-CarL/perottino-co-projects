#!/usr/bin/env bash
# Dockerless publisher for the Iron Meridian app subtree in the projects repo.
set +x                                  # Never trace registry authentication.
set -euo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: infra/build-image.sh [--smoke] FULL_GIT_SHA ECR_REPOSITORY [AWS_REGION]

Publish to an existing, project-owned ECR repository with IMMUTABLE tags.
Region defaults to AWS_REGION or AWS_DEFAULT_REGION. Requires Bash, Git,
Python 3, Node >=22, AWS CLI v2, and npm >=10 if installing dependencies.
The build downloads a checksum-pinned crane and a digest-pinned Node base.
Only the verified repository@sha256:... is written to stdout.

Default: stage committed app files and use FULL_GIT_SHA as the tag.
--smoke: stage only committed infra/smoke.mjs as /app/app.mjs, skip npm,
         and use smoke-FULL_GIT_SHA as the tag.
In ECS, set command ["node","/app/app.mjs"] and RELEASE_SHA=FULL_GIT_SHA
(without the smoke- prefix).
EOF
}

die() { printf 'build-image: %s\n' "$*" >&2; exit 1; }
note() { printf 'build-image: %s\n' "$*" >&2; }
if [[ ${1:-} == --help || ${1:-} == -h ]]; then usage; exit 0; fi
mode=app
if [[ ${1:-} == --smoke ]]; then mode=smoke; shift; fi
if (( $# < 2 || $# > 3 )); then usage >&2; exit 2; fi
commit=$1
repo=$2
region=${3:-${AWS_REGION:-${AWS_DEFAULT_REGION:-}}}
[[ $commit =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || die 'pass a full lowercase Git commit SHA, not a ref or abbreviation'
[[ $repo =~ ^[a-z0-9]+([._/-][a-z0-9]+)*$ && ${#repo} -ge 2 && ${#repo} -le 256 ]] \
  || die 'pass an ECR repository name, not a URI or tag'
[[ $region =~ ^[a-z]{2}(-[a-z0-9]+)+-[0-9]+$ ]] || die 'specify the AWS region'
if [[ -n ${PEROTTINO_PROJECT_AWS_PREFIX:-} && $repo != "$PEROTTINO_PROJECT_AWS_PREFIX"* ]]; then
  die 'repository is outside the configured project prefix'
fi
for tool in git python3 node aws; do
  command -v "$tool" >/dev/null || die "missing required tool: $tool"
done

app_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
# Use the checkout containing this script, not Git plumbing overrides or
# replacement objects from the caller's environment.
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_NAMESPACE \
  GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS
export GIT_NO_REPLACE_OBJECTS=1
resolved=$(git -C "$app_root" rev-parse --verify "$commit^{commit}") \
  || die 'requested commit is not available locally'
[[ $resolved == "$commit" ]] || die 'the supplied SHA is not the commit object ID'
prefix=$(git -C "$app_root" rev-parse --show-prefix)
tree=$(git -C "$app_root" rev-parse --verify "$commit:${prefix%/}") \
  || die 'the app directory does not exist at the supplied commit'
[[ $(git -C "$app_root" cat-file -t "$tree") == tree ]] || die 'committed app path is not a directory'
tag=$commit
if [[ $mode == smoke ]]; then tag=smoke-$commit; fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/iron-meridian-image.XXXXXXXX") || die 'could not create a temporary directory'
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
tmp=$(cd -- "$tmp" && pwd -P)
mkdir -- "$tmp/home" "$tmp/docker" "$tmp/cache" "$tmp/app"
printf '{"auths":{}}\n' > "$tmp/docker/config.json"

# Stage exact Git blobs, not the index/worktree and not git-archive export
# filters. Exclude dotpaths and build/test/operational directories.
python3 -I - "$app_root" "$tree" "$mode" "$tmp" >&2 <<'PY'
import base64
import gzip
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tarfile
from urllib.parse import urlsplit

repo, tree, mode, scratch = sys.argv[1:]
tmp = Path(scratch)
app = tmp / "app"

def fail(message):
    sys.exit("build-image: " + message)

def git(*args, **kwargs):
    return subprocess.run(["git", "-C", repo, *args], check=True, **kwargs)

listing = git("ls-tree", "-rz", "--full-tree", tree, stdout=subprocess.PIPE).stdout
for record in listing.split(b"\0"):
    if not record:
        continue
    meta, name = record.split(b"\t", 1)
    if mode == "smoke" and name != b"infra/smoke.mjs":
        continue
    try:
        path = PurePosixPath(name.decode("utf-8"))
    except UnicodeDecodeError:
        fail("app paths must be UTF-8")
    if path.is_absolute() or ".." in path.parts or "\\" in str(path) \
            or any(ord(c) < 32 for c in str(path)):
        fail("unsafe path in the committed app tree")
    if mode == "app" and (
        path.parts[0] in {"infra", "test", "tests"}
        or any(p.startswith(".") or p in {"node_modules", "__pycache__"} for p in path.parts)
    ):
        continue
    if path.suffix.lower() in {".pem", ".key", ".p12", ".pfx", ".jks"}:
        fail("credential-like file in the app tree; remove it from the release")
    gitmode, kind, oid = meta.decode("ascii").split()
    if kind != "blob" or gitmode not in {"100644", "100755"}:
        fail("runtime source must use regular files, not Git symlinks or submodules")
    dest = app / ("app.mjs" if mode == "smoke" else path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open("xb") as dest_file:
        git("cat-file", "blob", oid, stdout=dest_file)
    dest.chmod(0o755 if gitmode == "100755" else 0o644)

if not (app / "app.mjs").is_file():
    fail(("infra/smoke.mjs" if mode == "smoke" else "app.mjs") + " is missing at the supplied commit")

def read_json(path):
    try:
        value = json.loads(path.read_bytes())
    except (OSError, ValueError):
        fail(path.name + " must contain a valid JSON object")
    if not isinstance(value, dict):
        fail(path.name + " must contain a valid JSON object")
    return value

def has_deps(package):
    require_lock = False
    for key in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies"):
        deps = package.get(key, {})
        if not isinstance(deps, dict) or any(
            not isinstance(spec, str) or not re.fullmatch(r"[a-zA-Z0-9_.+*^~<>=| -]+", spec)
            for spec in deps.values()
        ):
            fail("dependency specs must be standard public npm versions/ranges/tags")
        require_lock |= bool(deps)
    return require_lock

manifest_path = app / "package.json"
lock_path = app / "package-lock.json"
if manifest_path.is_file():
    manifest = read_json(manifest_path)
    if manifest.get("workspaces") or manifest.get("overrides"):
        fail("npm workspaces and overrides are not supported by this app publisher")
    needs_npm = has_deps(manifest)
    if needs_npm and not lock_path.is_file():
        fail("dependencies require a committed package-lock.json (lockfileVersion 3)")
    if lock_path.is_file():
        lock = read_json(lock_path)
        packages = lock.get("packages")
        if lock.get("lockfileVersion") != 3 or not isinstance(packages, dict) or "" not in packages:
            fail("package-lock.json must be an npm v3 lockfile")
        for key, package in packages.items():
            if not isinstance(package, dict):
                fail("invalid package record in package-lock.json")
            if not key:
                continue
            path = PurePosixPath(key)
            if path.is_absolute() or not path.parts or path.parts[0] != "node_modules" \
                    or ".." in path.parts or "\\" in key or package.get("link"):
                fail("local or linked npm packages are not supported")
            url = package.get("resolved", "")
            integrity = package.get("integrity", "")
            if not isinstance(url, str) or not re.fullmatch(
                r"https://registry\.npmjs\.org/[a-zA-Z0-9@_./%+-]+\.tgz", url
            ) or ".." in PurePosixPath(urlsplit(url).path).parts:
                fail("all locked npm packages must resolve to public registry.npmjs.org tarballs")
            if not isinstance(integrity, str) or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", integrity):
                fail("all locked npm packages must have SHA-512 integrity")
            try:
                base64.b64decode(integrity[7:], validate=True)
            except ValueError:
                fail("invalid npm package integrity")
            has_deps(package)
    if needs_npm:
        npm = shutil.which("npm")
        if not npm:
            fail("npm >=10 is required to install dependencies")
        # No ambient npmrc, tokens, AWS credentials, git config or lifecycle scripts.
        env = {"PATH": os.environ["PATH"], "HOME": str(tmp / "home"), "CI": "true"}
        npm_version = subprocess.run([npm, "--version"], env=env, cwd=app,
                                     stdout=subprocess.PIPE, text=True, check=True).stdout
        if not re.match(r"(?:1[0-9]|[2-9][0-9])\.", npm_version):
            fail("npm >=10 is required to install dependencies")
        user_config, global_config = (tmp / "empty-user.npmrc", tmp / "empty-global.npmrc")
        user_config.touch()
        global_config.touch()
        result = subprocess.run([
            npm, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund",
            "--os=linux", "--cpu=x64", "--libc=glibc", "--strict-ssl",
            "--registry=https://registry.npmjs.org", "--userconfig=" + str(user_config),
            "--globalconfig=" + str(global_config), "--cache=" + str(tmp / "cache"),
        ], cwd=app, env=env)
        if result.returncode:
            fail("locked production dependency install failed")
        (app / "node_modules" / ".package-lock.json").unlink(missing_ok=True)
elif lock_path.is_file():
    fail("package-lock.json requires a committed package.json")

# Normalize file order, times, ownership and modes. Code is root-owned but
# readable by the unprivileged 1000:1000 runtime. npm .bin links may stay
# only if they resolve within the staged app.
with (tmp / "layer.tar.gz").open("wb") as raw, \
        gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as gz, \
        tarfile.open(fileobj=gz, mode="w", format=tarfile.PAX_FORMAT) as layer:
    for path in [app, *sorted(app.rglob("*"))]:
        entry = layer.gettarinfo(str(path), str(path.relative_to(tmp)))
        entry.uid = entry.gid = entry.mtime = 0
        entry.uname = entry.gname = ""
        if entry.isfile():
            # Store file contents even if the filesystem uses hard links.
            entry.mode = 0o755 if path.stat().st_mode & stat.S_IXUSR else 0o644
            with path.open("rb") as contents:
                layer.addfile(entry, contents)
            continue
        if entry.isdir():
            entry.mode = 0o755
        elif entry.issym() and not os.path.isabs(entry.linkname):
            try:
                path.resolve(strict=True).relative_to(app)
            except (ValueError, OSError, RuntimeError):
                fail("npm left a broken or escaping symlink")
        else:
            fail("unexpected special file in the staged app")
        layer.addfile(entry)
PY

# Use the caller's explicit trust bundle when set. Node's built-in public CA
# bundle also works in minimal runners whose system bundle is incomplete.
if [[ -n ${SSL_CERT_FILE:-} ]]; then
  [[ -r $SSL_CERT_FILE ]] || die 'SSL_CERT_FILE is unreadable'
  ca_bundle=$SSL_CERT_FILE
else
  ca_bundle=$tmp/roots.pem
  env -i PATH="$PATH" HOME="$tmp/home" node -e \
    'process.stdout.write(require("node:tls").rootCertificates.join("\n") + "\n")' > "$ca_bundle"
fi

aws_cli() {
  AWS_CA_BUNDLE="${AWS_CA_BUNDLE:-$ca_bundle}" AWS_PAGER='' AWS_CLI_AUTO_PROMPT=off \
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS=true aws --region "$region" --no-cli-pager "$@"
}
destination=$(aws_cli ecr describe-repositories --repository-names "$repo" \
  --query 'repositories[0].[registryId,repositoryUri,imageTagMutability,repositoryArn]' --output text) \
  || die 'cannot inspect the existing ECR repository'
read -r account uri mutability arn extra <<< "$destination"
suffix=amazonaws.com
if [[ $region == cn-* ]]; then suffix=amazonaws.com.cn; fi
registry=$account.dkr.ecr.$region.$suffix
[[ $account =~ ^[0-9]{12}$ && $uri == "$registry/$repo" && -z $extra ]] || die 'unexpected ECR repository URI'
[[ $mutability == IMMUTABLE ]] || die 'repository must be IMMUTABLE with no tag exclusions'
[[ $arn == "arn:aws:ecr:$region:$account:repository/$repo" ]] || die 'unexpected ECR repository ARN'
aws_cli ecr list-tags-for-resource --resource-arn "$arn" --query tags --output json | python3 -I -c '
import json, os, sys
expected = json.loads(os.environ["PEROTTINO_PROJECT_AWS_TAGS"])
assert expected.get("factory:s")
expected.update({"perottino:application":"iron-meridian","iron:component":"registry"})
actual = {row["Key"]:row["Value"] for row in json.load(sys.stdin)}
sys.exit(0 if all(actual.get(k) == v for k,v in expected.items()) else 1)
' || die 'repository does not have exact Iron Meridian ownership tags'

# Release digests from the upstream checksums.txt and GitHub release asset metadata.
crane_version=v0.22.1
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64) host=Linux_x86_64; hash=0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0 ;;
  Linux/aarch64|Linux/arm64) host=Linux_arm64; hash=898c0cff975f898a33e8c4580bdafb0e7c02c7faa33374e946762f97c4ab7110 ;;
  Darwin/x86_64) host=Darwin_x86_64; hash=6fedd06a648c11335f0e8b9547e4783002c30e9336047fec292942cd518bb799 ;;
  Darwin/arm64) host=Darwin_arm64; hash=2231fc8df8806d20d680ff1225db44e095a55dd6ac1ae8eced4faf4b278b78fb ;;
  *) die 'unsupported publisher host; use Linux or macOS on x86_64 or arm64' ;;
esac
note "fetching verified crane $crane_version ($host)"
python3 -I - "$ca_bundle" "$tmp" "$crane_version" "$host" "$hash" <<'PY'
import hashlib
import io
from pathlib import Path
import ssl
import sys
import tarfile
import urllib.request

ca, scratch, version, host, digest = sys.argv[1:]
url = f"https://github.com/google/go-containerregistry/releases/download/{version}/go-containerregistry_{host}.tar.gz"
try:
    with urllib.request.urlopen(url, context=ssl.create_default_context(cafile=ca), timeout=45) as response:
        data = response.read(25_000_001)
    if hashlib.sha256(data).hexdigest() != digest:
        sys.exit("build-image: crane asset checksum mismatch; refusing to execute it")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        if not archive.getmember("crane").isfile():
            sys.exit("build-image: verified crane archive has an unexpected format")
        binary = Path(scratch) / "crane"
        binary.write_bytes(archive.extractfile("crane").read())
        binary.chmod(0o700)
except (OSError, tarfile.TarError, KeyError) as error:
    sys.exit(f"build-image: could not acquire verified crane: {error}")
PY

crane() {
  env -i PATH="$PATH" HOME="$tmp/home" DOCKER_CONFIG="$tmp/docker" \
    XDG_CONFIG_HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/home" SSL_CERT_FILE="$ca_bundle" "$tmp/crane" "$@"
}

# Docker Official Image node:22.24.0-bookworm-slim, linux/amd64 child
# manifest (not the multi-arch index). The public ECR Docker mirror serves
# the identical content if Docker Hub is unavailable.
base_digest=sha256:7d44e1134e45410e9d513b5b0ca605e0d5b2140eee40fcf77e85f3dded87e4ce
build_local() {
  crane mutate --platform linux/amd64 --append "$tmp/layer.tar.gz" \
    --user 1000:1000 --workdir /app --cmd 'node,/app/app.mjs' \
    --label "org.opencontainers.image.revision=$commit" \
    --output "$tmp/image.tar" --tag "$uri:$tag" "$1" >&2
}
note "assembling $mode image for $tag (linux/amd64)"
if ! build_local "docker.io/library/node@$base_digest"; then
  rm -f -- "$tmp/image.tar"
  note 'Docker Hub build failed; trying the identical pinned base in the public ECR mirror'
  build_local "public.ecr.aws/docker/library/node@$base_digest" || die 'failed to assemble image'
fi
expected=$(crane digest --tarball "$tmp/image.tar")
[[ $expected =~ ^sha256:[0-9a-f]{64}$ ]] || die 'local image digest is invalid'

tag_digest() {
  local result
  if result=$(aws_cli ecr describe-images --registry-id "$account" --repository-name "$repo" \
      --image-ids "imageTag=$tag" --query 'imageDetails[0].imageDigest' --output text 2>&1); then
    [[ $result =~ ^sha256:[0-9a-f]{64}$ ]] || die 'ECR returned an invalid image digest'
    printf '%s\n' "$result"
  elif [[ $result != *'(ImageNotFoundException)'* ]]; then
    printf '%s\n' "$result" >&2
    return 1
  fi
}
stored=$(tag_digest) || die 'could not check the requested ECR tag'
if [[ -n $stored && $stored != "$expected" ]]; then
  die "immutable tag $tag already points to another image ($stored, built $expected)"
fi
if [[ -z $stored ]]; then
  if ! aws_cli ecr get-login-password | crane auth login "$registry" --username AWS --password-stdin >&2; then
    die 'ECR login failed'
  fi
  # A concurrent identical publication or an interrupted response is safe
  # only if ECR independently confirms this exact manifest digest.
  if ! crane push "$tmp/image.tar" "$uri:$tag" >&2; then
    note 'push reported failure; checking whether ECR nevertheless has the expected image'
  fi
  for try in 1 2 3; do
    stored=$(tag_digest) || die 'could not verify the published ECR tag'
    if [[ -n $stored || $try == 3 ]]; then break; fi
    sleep 1
  done
  [[ $stored == "$expected" ]] || die "ECR did not confirm $tag at $expected (found ${stored:-no image})"
fi
printf '%s@%s\n' "$uri" "$expected"
