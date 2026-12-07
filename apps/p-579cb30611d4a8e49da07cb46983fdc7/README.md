# crew-95a7115d Internal Issue Board

The board renders three status columns over HTTPS. DynamoDB stores issues between requests. Every API Gateway route requires `AWS_IAM`; there is no public default route, CORS, or Lambda function URL. Use the signed client to create and move issues and to render the board. Anonymous requests must fail at API Gateway before the handler receives them.

## Test and deploy

1. From this directory run `python3 -B -m unittest -v` and `python3 -B render_stack.py` to review rendered CloudFormation. The unit tests use an in-memory store and mocked DynamoDB; they do not validate live IAM or persistence.
2. In the employee environment, use the native AWS role and supplied project variables. Verify the account (`aws sts get-caller-identity`), `AWS_REGION=us-east-1`, and existing stack (`aws cloudformation describe-stacks --region us-east-1 --stack-name "${PEROTTINO_PROJECT_AWS_PREFIX}board95a7"`; a missing stack is expected on first deploy). Review any existing resources before updating.
3. Deployment needs CloudFormation and scoped permissions for the resources in `stack.yaml`, including passing the supplied Lambda execution role. Confirm that role trusts Lambda and allows `PutItem`, `GetItem`, `UpdateItem` and `Scan` against only this board's DynamoDB table plus writes to its Lambda log group. Do not edit shared roles from this project. An authorized operator grants employees `execute-api:Invoke` for this API's `GET /`, `POST /issues`, `GET /issues/{id}` and `PATCH /issues/{id}` routes on `$default` only.
4. Deploy from the clean intended commit with `bash deploy.sh --no-execute-changeset`. Inspect the proposed change set and run the named execution only when approved. Alternatively run `bash deploy.sh` to deploy the verified project stack directly within scope. The script embeds the tracked board code and records the revision in the stack and board. Stack outputs include the base HTTPS URL, table ARN, API ID and deployed SHA. Expiry is a tag for operator cleanup, not automatic deletion.

If CloudFormation reports `ROLLBACK_COMPLETE` after failed creation, the stack cannot be updated. Inspect stack events and resource statuses, resolve the underlying permission denial, and confirm the exact project stack has no live resources or data. With authorization, delete only that failed stack record and wait for deletion before retrying. Keep required tags and IAM authorization in place. The deployment operator needs scoped API Gateway v2 create/tag permissions, including `apigateway:POST` on the API Gateway tag resource when required by the service.

## Verify HTTPS access and persistence

Use Python 3 with `botocore` installed (in this AWS CLI v2 Debian image, set `PYTHONPATH=/usr/lib/python3/dist-packages/awscli` to use the bundled botocore). Activate your own authorized employee role and set `URL` to the `BoardUrl` stack output. The script signs only the project's `execute-api` URL format in `us-east-1`, uses the default credential chain, does not follow redirects, and prints no authorization headers.

Run `/usr/bin/python3 -B smoke.py "$URL" "$SHA"` with `SHA` set to the exact reviewed deployment revision. It verifies unsigned UI/create/read/move denial, the signed UI marker and revision, and an Open → In Progress transition confirmed by a fresh signed read. It creates one synthetic issue per successful run and prints no issue IDs or response bodies. The manual equivalent follows:

```sh
umask 077
BOARD_HTML=$(mktemp)
client() { /usr/bin/python3 -B request.py "$URL" "$@"; }
client GET / --anonymous
client POST /issues '{"title":"Synthetic verification"}' --anonymous
client GET / > "$BOARD_HTML"
client POST /issues '{"title":"Synthetic verification"}'
# Set ID to the returned synthetic issue ID. Do not commit output or IDs.
client PATCH "/issues/$ID" '{"status":"In Progress"}'
client GET "/issues/$ID"
client GET "/issues/$ID" --anonymous
client PATCH "/issues/$ID" '{"status":"Done"}' --anonymous
```

Expect unsigned calls to return 401/403, signed UI 200 with `crew-95a7115d` and the exact deployed SHA (open the downloaded HTML locally), create 201 with `Open`, update 200, and the separate signed GET 200 with `In Progress`. Keep the downloaded board and response data outside the checkout or delete the file immediately after verification. Do not share signed headers, credentials or private issue contents.

## Authorized cleanup

When verification is complete and cleanup is authorized, confirm the account, region, exact stack and tags. Delete only `${PEROTTINO_PROJECT_AWS_PREFIX}board95a7` via `aws cloudformation delete-stack --region us-east-1 --stack-name "$STACK"`, then `aws cloudformation wait stack-delete-complete --region us-east-1 --stack-name "$STACK"`. This removes the API, function, log group and board table (including all data). Have the IAM administrator remove the endpoint-specific invoke grants; do not delete shared roles. Do not merge or delete the delivery PR as part of cleanup.
