#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
: "${PEROTTINO_PROJECT_AWS_PREFIX:?}" "${PEROTTINO_PROJECT_RUNTIME_ROLE_ARN:?}" "${PEROTTINO_PROJECT_AWS_TAGS:?}" "${AWS_REGION:?}"
[[ $AWS_REGION == us-east-1 ]]
account=$(aws sts get-caller-identity --region "$AWS_REGION" --query Account --output text)
[[ $PEROTTINO_PROJECT_RUNTIME_ROLE_ARN == arn:aws:iam::"$account":role/* ]]
name=${PEROTTINO_PROJECT_AWS_PREFIX}board95a7
[[ ${#name} -le 64 ]]
[[ -z $(git status --porcelain -- .) ]]
rev=$(git rev-parse HEAD)
expiry=$(date -u -d '+7 days' +%Y-%m-%dT%H:%M:%SZ)
mapfile -t tags < <(python3 -c 'import json,os; print("\n".join(k+"="+v for k,v in json.loads(os.environ["PEROTTINO_PROJECT_AWS_TAGS"]).items()))')
[[ ${#tags[@]} -gt 0 ]]
tmp=$(mktemp)
trap 'rm -f -- "$tmp"' EXIT
python3 -B render_stack.py > "$tmp"
printf 'Deploying %s (%s) in account %s, %s\n' "$name" "$rev" "$account" "$AWS_REGION"
aws cloudformation deploy --region "$AWS_REGION" --stack-name "$name" --template-file "$tmp" \
  --parameter-overrides "ResourceName=$name" "RuntimeRoleArn=$PEROTTINO_PROJECT_RUNTIME_ROLE_ARN" "Revision=$rev" \
  --tags "${tags[@]}" "perottino:revision=$rev" perottino:run=crew-95a7115d "perottino:expires-at=$expiry" \
  --no-fail-on-empty-changeset "$@"
aws cloudformation describe-stacks --region "$AWS_REGION" --stack-name "$name" --query 'Stacks[0].Outputs'
