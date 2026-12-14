# Field Day Festival Planner

Field Day is a fictional one-day maker festival on June 12, 2027. The demo uses only synthetic content. A Node.js 22 Lambda serves the site and both same-origin APIs from one Function URL.

## Walking buffer

The planner remembers the walking-buffer setting with the existing selections and budget on the same origin. It is off for new plans and older saves without the setting. Enabling it flags tight connections immediately without changing the itinerary or budget.

`POST /api/plan` accepts `{ ids, budget, walk? }`, with `walk` an optional boolean (default `false`). Overlaps always return `{ ids, type: "overlap" }`. With `walk: true`, a non-overlapping gap under 15 minutes between different venues returns `{ ids, type: "walking", gapMinutes }`, with the IDs in chronological order. Exactly 15 minutes and same-venue adjacency are allowed. Run `node --test` from this directory to check the API and planner.

## Build and release

Use the approved **full SHA of the shared PR head**, not a working tree or moving branch name. From the project directory in the authorized checkout, with Git, Bash, Python 3, Node.js 22+ and AWS CLI:

```bash
set -euo pipefail
unset AWS_REGION
export AWS_DEFAULT_REGION=us-east-1
stack="${PEROTTINO_PROJECT_AWS_PREFIX:?}field-day"
bucket="${PEROTTINO_PROJECT_BUCKET_PREFIX:?}field-day-release"
sha=REPLACE_WITH_APPROVED_FULL_SHA
key="releases/$sha/field-day.zip"
work=$(mktemp -d)
./infra/package.sh "$sha" "$work/field-day.zip"
aws sts get-caller-identity --query Account --output text
```

Confirm the account matches the authorized AWS project account. Before provisioning, inspect the function and stack by name and check the artifact bucket by name. Proceed only for confirmed missing resources or verified project-owned resources; do not treat AccessDenied as absence. The artifact bucket must be in `us-east-1`, private (all four S3 Block Public Access settings enabled), and project-tagged. On first setup only, create it in `us-east-1` with `aws s3api create-bucket --bucket "$bucket" --object-ownership BucketOwnerEnforced`, then apply Block Public Access using `aws s3api put-public-access-block --bucket "$bucket" --public-access-block-configuration 'BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true'`. Apply the required tags before uploading:

```bash
python3 -c 'import json,os; print(json.dumps({"TagSet":[{"Key":k,"Value":v} for k,v in json.loads(os.environ["PEROTTINO_PROJECT_AWS_TAGS"]).items()]}))' > "$work/s3-tags.json"
aws s3api put-bucket-tagging --bucket "$bucket" --tagging "file://$work/s3-tags.json"
```

Check `aws s3api head-object --bucket "$bucket" --key "$key"` before upload. If it exists, download and verify the archived file contents against the local ZIP; never overwrite a release key. If confirmed missing, upload with `aws s3 cp "$work/field-day.zip" "s3://$bucket/$key"`. Use the **template from the same approved SHA**:

```bash
git show "$sha:$(git rev-parse --show-prefix)infra/stack.yaml" > "$work/stack.yaml"
mapfile -t tags < <(python3 -c 'import json,os; [print(k+"="+v) for k,v in json.loads(os.environ["PEROTTINO_PROJECT_AWS_TAGS"]).items()]')
((${#tags[@]} > 0))
aws cloudformation deploy --stack-name "$stack" --template-file "$work/stack.yaml" \
  --parameter-overrides RuntimeRoleArn="${PEROTTINO_PROJECT_RUNTIME_ROLE_ARN:?}" \
      ArtifactBucket="$bucket" ArtifactKey="$key" ReleaseSha="$sha" \
  --tags "${tags[@]}" --no-fail-on-empty-changeset
url=$(aws cloudformation describe-stacks --stack-name "$stack" \
  --query 'Stacks[0].Outputs[?OutputKey==`FunctionUrl`].OutputValue | [0]' --output text)
node infra/smoke.mjs "$url" "$sha"
```

The existing Lambda execution role is reused without IAM changes. The stack grants anonymous invocation only through its Function URL; the ZIP bucket is not public. If the CLI reports an uncertain deployment outcome, inspect stack events, outputs, and the live release before retrying.

## Rollback and removal

For rollback, deploy the previous approved SHA using its template and existing ZIP at that SHA's release key; rerun all smoke checks and confirm the previous SHA live. Retain rollback artifacts while the demo is active. For authorized removal only, delete the named stack and wait for `aws cloudformation wait stack-delete-complete --stack-name "$stack"`; then remove its release artifacts and delete the dedicated bucket once empty. Do not remove the shared runtime role. Keep the public demo online during verification.

## If stack deployment is unavailable

The [direct Lambda fallback](infra/lambda-cli.md) is an initial-release-only option. It needs explicit release lead approval and a current CLI that supports URL-only invoke permissions. Do not use both provisioning paths for the same function.
