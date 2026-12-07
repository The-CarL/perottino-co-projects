#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1
stack="${PEROTTINO_PROJECT_AWS_PREFIX:?}hello95a7"
: "${PEROTTINO_PROJECT_RUNTIME_ROLE_ARN:?}" "${PEROTTINO_PROJECT_AWS_TAGS:?}"
sha=$(git rev-parse HEAD)
if [[ -n $(git status --porcelain -- .) ]]; then
    echo 'Commit or remove project changes before deployment' >&2
    exit 1
fi
account=$(aws sts get-caller-identity --query Account --output text)
[[ "$PEROTTINO_PROJECT_RUNTIME_ROLE_ARN" == "arn:aws:iam::${account}:role/"* ]]
printf 'Target: account=%s region=%s stack=%s revision=%s\n' "$account" "$AWS_REGION" "$stack" "$sha"
file=$(mktemp)
trap 'rm -f -- "$file"' EXIT
python3 template.py > "$file"
mapfile -t tags < <(python3 -c 'import json,os,sys; print("\n".join(f"{k}={v}" for k,v in (json.loads(os.environ["PEROTTINO_PROJECT_AWS_TAGS"]) | {"perottino:commit":sys.argv[1], "perottino:run":"crew-95a7115d", "perottino:expiry":sys.argv[2]}).items()))' "$sha" "${PROJECT_EXPIRY:?Set PROJECT_EXPIRY to the agreed teardown date}")
aws cloudformation deploy --template-file "$file" --stack-name "$stack" \
  --parameter-overrides "RuntimeRoleArn=$PEROTTINO_PROJECT_RUNTIME_ROLE_ARN" \
  --tags "${tags[@]}" --no-fail-on-empty-changeset
aws cloudformation describe-stacks --stack-name "$stack" \
  --query 'Stacks[0].Outputs[?OutputKey==`PageUrl`].OutputValue | [0]' --output text
