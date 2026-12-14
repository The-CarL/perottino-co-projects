# Direct Lambda fallback (requires release lead approval)

Use only if the release lead approves operating without a CloudFormation stack. Do not mix this route with stack management. Before any write, verify the caller account against the authorized project account, pin `AWS_DEFAULT_REGION=us-east-1` (and unset any conflicting `AWS_REGION`), and confirm the named stack is absent. If you cannot determine the state, stop. Check the function, tags, configuration, resource policy, and URL by name; do not adopt an existing function unless it is verified as the project-owned direct deployment. AccessDenied is not evidence of absence.

Use the verified shared PR SHA, `work`, and ZIP from the main README. Set `fn="$stack"`; in the release record report **stack: none (direct Lambda)** and the function name. Do not create the artifact bucket for this route. Before any AWS write, require an AWS CLI that models the URL-only invocation condition:

```bash
aws lambda add-permission --generate-cli-skeleton > "$work/permission-model.json"
python3 -c 'import json,sys; assert "InvokedViaFunctionUrl" in json.load(open(sys.argv[1]))' "$work/permission-model.json"
```

If that check fails, stop and use a current AWS CLI v2. Never substitute unconditional `lambda:InvokeFunction` access or use `--no-sign-request` on deployment commands. Use a modern client for all subsequent commands.

For confirmed first provisioning:

```bash
aws lambda create-function --function-name "$fn" --runtime nodejs22.x \
  --handler index.handler --role "${PEROTTINO_PROJECT_RUNTIME_ROLE_ARN:?}" \
  --timeout 5 --memory-size 128 --zip-file "fileb://$work/field-day.zip" \
  --environment "Variables={RELEASE_SHA=$sha}" --tags "${PEROTTINO_PROJECT_AWS_TAGS:?}"
aws lambda wait function-active-v2 --function-name "$fn"
aws lambda create-function-url-config --function-name "$fn" --auth-type NONE --invoke-mode BUFFERED
aws lambda add-permission --function-name "$fn" --statement-id field-day-public-url \
  --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE
aws lambda add-permission --function-name "$fn" --statement-id field-day-invoke-via-url \
  --action lambda:InvokeFunction --principal '*' --invoked-via-function-url
```

Read `aws lambda get-policy --function-name "$fn"` and check that the two anonymous grants have, respectively, `lambda:FunctionUrlAuthType = NONE` and `lambda:InvokedViaFunctionUrl = true`, with no broader anonymous grants. Verify the configured role, tags, and ZIP hash (`CodeSha256` is the base64-encoded SHA-256 of the ZIP bytes submitted). Obtain `url` using `aws lambda get-function-url-config --function-name "$fn" --query FunctionUrl --output text` and run all README smoke checks. If an AWS write returns an unknown result or a waiter fails, read the function state, URL configuration or policy as applicable before attempting any further write. If initial provisioning is incomplete, reconcile only the missing step once its state and ownership are confirmed.

## Follow-on releases and rollback

To avoid code and `RELEASE_SHA` changing separately on a live URL, this fallback is for the **initial release only** until a version/alias-based update procedure is approved and tested. Do not modify the live function in place or delete/recreate the URL to roll back. If there is no previous release, report that there is no rollback target. For a future update design, preserve the existing URL and switch atomically between published, smoke-tested versions with their own code and release configuration.

For owner-authorized takedown only, verify the function, URL configuration, and both statement IDs by name first. Run only the commands applicable to resources and statements confirmed present, reconciling any unknown result before retrying:

```bash
aws lambda delete-function-url-config --function-name "$fn"
aws lambda remove-permission --function-name "$fn" --statement-id field-day-public-url
aws lambda remove-permission --function-name "$fn" --statement-id field-day-invoke-via-url
```

Verify the URL configuration is absent and the anonymous grants are gone. If teardown (not just takedown) is authorized, run `aws lambda delete-function --function-name "$fn"` and verify the named function is absent. Do not delete the runtime IAM role or unrelated resources. Do not run removal as part of verification.
