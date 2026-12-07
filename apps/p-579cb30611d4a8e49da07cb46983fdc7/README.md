# crew-95a7115d Internal Issue Board

The board runs on a Lambda Function URL using `AWS_IAM` and a private DynamoDB table. Authorized employees can read the HTML board over signed HTTPS and use the signed client to create issues and move them across Open, In Progress and Done. Do not add anonymous invoke permissions. There is no API Gateway resource in this deployment.

## Test and deploy

1. From this directory run `python3 -B -m unittest -v` and `python3 -B render_stack.py` to review rendered CloudFormation. The unit tests exercise the Function URL event format and board operations with an in-memory store and mocked DynamoDB; they do not validate live IAM or persistence.
2. Use the native AWS role and supplied project variables. Confirm the account (`aws sts get-caller-identity`), `AWS_REGION=us-east-1`, and exact stack (`aws cloudformation describe-stacks --region us-east-1 --stack-name "${PEROTTINO_PROJECT_AWS_PREFIX}url95a8"`; absence is expected on first deploy). Inspect existing stack resources before updating. Do not deploy to or remove the failed `board95a7` and `url95a7` stacks.
3. Deployment uses CloudFormation and the supplied Lambda runtime role. The role needs `PutItem`, `GetItem`, `UpdateItem` and `Scan` on the board table and permission to write Lambda logs. Employee callers in the same account use their existing identity permissions: `lambda:InvokeFunctionUrl` for this function with `lambda:FunctionUrlAuthType` equal to `AWS_IAM`, plus `lambda:InvokeFunction` scoped to this function with `lambda:InvokedViaFunctionUrl` true. The stack does not grant invoke permissions or change shared IAM roles.
4. From a clean, verified commit, run `bash deploy.sh --no-execute-changeset` to inspect a proposed change set before execution, or `bash deploy.sh` to deploy directly within scope. It embeds the tracked board source, applies required project, revision, run and expiry tags, and outputs the Function URL, function and table ARNs, and deployed revision. Expiry is an operator-cleanup tag, not automatic deletion.

## Verify HTTPS access and persistence

Use Python 3 with `botocore` installed (in the AWS CLI v2 Debian image, set `PYTHONPATH=/usr/lib/python3/dist-packages/awscli` to use the bundled botocore). Set `URL` to the exact `BoardUrl` stack output, and `SHA` to the exact reviewed deployment revision. The script uses your existing employee credentials via the default credential chain, signs for service `lambda` in `us-east-1`, and does not follow redirects or print signed headers.

If the employee image's system CA store cannot verify the Function URL certificate, set `SSL_CERT_FILE=/usr/lib/python3/dist-packages/awscli/botocore/cacert.pem` to use the AWS CLI's installed trust bundle. Keep TLS verification enabled.

```sh
/usr/bin/python3 -B smoke.py "$URL" "$SHA"
```

Expect unsigned UI, create, read and move calls to return 401/403; signed UI 200 with `crew-95a7115d` and the exact deployed SHA; signed create 201 with `Open`; signed move 200; and a fresh signed GET 200 with `In Progress`. The check creates one synthetic issue on a successful run and prints only request IDs and verification results, not issue IDs or bodies.

To view the authenticated HTML or make individual signed requests:

```sh
umask 077
BOARD_HTML=$(mktemp)
client() { /usr/bin/python3 -B request.py "$URL" "$@"; }
client GET / > "$BOARD_HTML"
client POST /issues '{"title":"Synthetic verification"}'
# Set ID to the returned synthetic issue ID. Do not commit output or IDs.
client PATCH "/issues/$ID" '{"status":"In Progress"}'
client GET "/issues/$ID"
```

Open the saved HTML locally and then remove it. Keep all output containing issue data outside the checkout. Do not share credentials, signed headers or private issue contents.

## Authorized cleanup

After verification and only when authorized, confirm the account, region, exact stack and tags. Set `STACK=${PEROTTINO_PROJECT_AWS_PREFIX}url95a8`, run `aws cloudformation delete-stack --region us-east-1 --stack-name "$STACK"`, then `aws cloudformation wait stack-delete-complete --region us-east-1 --stack-name "$STACK"`. This removes the Function URL, function and table (including all data). Lambda manages its default log group outside the stack; an authorized CloudWatch Logs operator should check `/aws/lambda/$STACK`, set retention if needed, and remove that exact group after teardown if it exists. Do not delete shared roles, failed stacks, or the open delivery PR as part of this cleanup.
