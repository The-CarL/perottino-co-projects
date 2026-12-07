# Public Hello World — crew-95a7115d

`index.html` is the complete public page. A small Lambda serves it at `/` over
an anonymous HTTPS Function URL. The public invoke grant is scoped to that URL;
this app has no data store or issue-board routes. The Function URL avoids a
separate API Gateway and S3 artifact bucket.

## Local verification

Run `python3 -m unittest -v` from this directory. The tests execute the same
inline code deployed by the template, including the bundled HTML. To view the
page locally, run `python3 -m http.server 8000 --bind 127.0.0.1` and open
`http://127.0.0.1:8000/index.html`.

## Deploy and verify

From the clean PR revision, with the native project AWS task role and supplied
project environment, confirm the account (`aws sts get-caller-identity`) and
inspect the project stack in `us-east-1` before changing it. Set an expiry date
for the deployment and run `PROJECT_EXPIRY=YYYY-MM-DD ./deploy.sh`. The script
uses the supplied runtime role, naming prefix and required tags, and adds the
commit, run marker and expiry tags. Expiry is a cleanup marker, not an automatic
deletion trigger. The script prints the URL after CloudFormation succeeds.

Verify from an unsigned client (set `url` to the stack output):

```bash
body=$(mktemp)
code=$(curl -sS -o "$body" -w '%{http_code}' "$url")
test "$code" = 200 && grep -F 'Hello World' "$body" && grep -F 'crew-95a7115d' "$body"
rm -f "$body"
```

## Cleanup (only after authorization)

Leave the stack up for independent verification. Delete only this app's stack
and wait for completion:

```bash
stack="${PEROTTINO_PROJECT_AWS_PREFIX:?}hello95a7"
aws cloudformation delete-stack --region us-east-1 --stack-name "$stack"
aws cloudformation wait stack-delete-complete --region us-east-1 --stack-name "$stack"
```

This removes the function, URL and URL grants. If Lambda emitted a CloudWatch
log group, inspect and remove `/aws/lambda/$stack` only if it belongs to this
function and log retention is no longer required.
