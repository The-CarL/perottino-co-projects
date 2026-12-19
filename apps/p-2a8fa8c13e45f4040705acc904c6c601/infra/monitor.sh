#!/usr/bin/env bash
# No AWS writes except PutMetricAlarm on explicit `create`. Run one writer at
# a time: CloudWatch does not offer a conditional create-only PutMetricAlarm.
set -euo pipefail
exec python3 - "$@" <<'PY'
import argparse
from contextlib import nullcontext
import json
import os
import re
import subprocess
import sys
import tempfile


class Refusal(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refusal(message)


def project_inputs():
    prefix = os.getenv("PEROTTINO_PROJECT_AWS_PREFIX", "")
    elb_prefix = os.getenv("PEROTTINO_PROJECT_BALANCER_PREFIX", "")
    require(re.fullmatch(r"[A-Za-z0-9_-]{1,160}", prefix), "Missing/invalid project AWS prefix")
    require(re.fullmatch(r"[a-zA-Z0-9-]{1,31}", elb_prefix), "Missing/invalid project balancer prefix")
    try:
        tags = json.loads(os.getenv("PEROTTINO_PROJECT_AWS_TAGS", ""))
    except ValueError:
        raise Refusal("PEROTTINO_PROJECT_AWS_TAGS must be a JSON object") from None
    require(isinstance(tags, dict) and len(tags) <= 48 and
            all(0 < len(k) <= 128 and not k.lower().startswith("aws:")
                and isinstance(v, str) and len(v) <= 256 for k, v in tags.items()) and
            all(tags.get(k) for k in ("factory:project-id", "factory:environment")),
            "Invalid or incomplete project ownership tags")
    return prefix, elb_prefix, tags


def owned(tags, base, target):
    # ELB, CloudWatch and SNS return Key/Value; ECS returns key/value.
    actual = {}
    for tag in tags:
        key = tag.get("Key", tag.get("key"))
        value = tag.get("Value", tag.get("value"))
        require(key not in actual, f"Duplicate ownership tag on {target}")
        actual[key] = value
    require(all(actual.get(key) == value for key, value in base.items()),
            f"Cannot verify project ownership of {target}")


class AWS:
    def __init__(self, region):
        self.region = region
        self.caller = "not yet verified"

    def call(self, service, operation, *args, target, payload=None):
        iam_service = "elasticloadbalancing" if service == "elbv2" else service
        action = f"{iam_service}:" + "".join(part.title() for part in operation.split("-"))
        context = f"{action} (region={self.region}, caller={self.caller}, target={target})"
        command = ["aws", "--region", self.region, "--output", "json", "--no-cli-pager",
                   "--no-paginate", "--cli-connect-timeout", "5", "--cli-read-timeout", "10",
                   service, operation, *args]
        try:
            with (tempfile.NamedTemporaryFile(mode="w", encoding="utf-8") if payload is not None else nullcontext()) as data:
                if data is not None:
                    json.dump(payload, data)
                    data.flush()
                    command.extend(("--cli-input-json", "file://" + data.name))
                result = subprocess.run(
                    command, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=25,
                    env={**os.environ, "AWS_MAX_ATTEMPTS": "1", "AWS_CLI_AUTO_PROMPT": "off",
                         "AWS_IGNORE_CONFIGURED_ENDPOINT_URLS": "true"},
                )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise Refusal(f"{context}: {type(error).__name__}; reconcile state before retrying") from None
        if result.returncode:
            # Do not print arbitrary CLI stderr (which can contain environment or payload details).
            error = re.search(r"An error occurred \(([A-Za-z0-9_.-]{1,80})\)", result.stderr)
            detail = error[1] if error else f"AWS CLI exit {result.returncode}"
            raise Refusal(f"{context}: {detail}; reconcile state before retrying")
        require(result.stdout.strip() or payload is not None, f"{context}: missing AWS JSON response")
        try:
            output = json.loads(result.stdout) if result.stdout.strip() else {}
        except ValueError:
            raise Refusal(f"{context}: invalid AWS JSON response") from None
        require(isinstance(output, dict) and not any(output.get(k) for k in
                ("NextToken", "NextMarker", "nextToken")), f"{context}: incomplete response")
        return output


def resource_arn(arn, service, pattern, region, prefix):
    parts = arn.split(":", 5)
    require(len(parts) == 6 and parts[:4] == ["arn", "aws", service, region]
            and re.fullmatch(r"[0-9]{12}", parts[4]), f"Expected an exact {service} ARN in {region}")
    match = re.fullmatch(pattern, parts[5])
    require(match and match["name"].startswith(prefix) and match["name"] != prefix,
            f"Expected a project-prefixed {service} resource ARN")
    return parts[4], parts[5], match.groupdict()


def exact(rows, key, arn):
    require(isinstance(rows, list) and len(rows) == 1 and rows[0].get(key) == arn,
            f"Expected exactly one matching resource: {arn}")
    return rows[0]


def alarm_config(name, metric, namespace, dimensions, statistic, comparison, threshold,
                 period, points, missing, topic):
    return {
        "AlarmName": name,
        "ActionsEnabled": bool(topic),
        "AlarmActions": [topic] if topic else [],
        "OKActions": [],
        "InsufficientDataActions": [],
        "MetricName": metric,
        "Namespace": namespace,
        "Dimensions": [{"Name": key, "Value": value} for key, value in dimensions.items()],
        "Statistic": statistic,
        "ComparisonOperator": comparison,
        "Threshold": threshold,
        "Period": period,
        "EvaluationPeriods": 3,
        "DatapointsToAlarm": points,
        "TreatMissingData": missing,
    }


def same_config(existing, expected):
    for key, value in expected.items():
        actual = existing.get(key, [] if isinstance(value, list) else None)
        if key == "Dimensions":
            dim_pairs = lambda dims: sorted((dim["Name"], dim["Value"]) for dim in dims)
            if dim_pairs(actual) != dim_pairs(value):
                return False
        elif actual != value:
            return False
    return not any(existing.get(key) for key in
                   ("Metrics", "ExtendedStatistic", "ThresholdMetricId",
                    "EvaluateLowSampleCountPercentile", "Unit"))


def inspect_alarms(aws, configs, account, base_tags):
    names = list(configs)
    data = aws.call("cloudwatch", "describe-alarms", "--alarm-names", *names,
                    "--alarm-types", "MetricAlarm", "CompositeAlarm", target=", ".join(names))
    require(not data.get("CompositeAlarms"), "An exact monitor name is occupied by a composite alarm")
    found = {}
    for alarm in data.get("MetricAlarms", []):
        name = alarm["AlarmName"]
        arn = f"arn:aws:cloudwatch:{aws.region}:{account}:alarm:{name}"
        require(name in configs and name not in found and alarm.get("AlarmArn") == arn,
                "CloudWatch returned a nonmatching alarm")
        tags = aws.call("cloudwatch", "list-tags-for-resource", "--resource-arn", arn,
                        target=arn)["Tags"]
        owned(tags, base_tags, arn)
        found[name] = alarm
    return found


def main():
    parser = argparse.ArgumentParser(
        prog="monitor.sh",
        description="Inspect or create up to four tagged alarms for one verified public ALB target group.",
        epilog="Create never updates, adopts or deletes existing alarms. Keep only one writer per alarm set. "
               "Status is read-only and does not fail solely because an alarm is absent or in ALARM.",
        allow_abbrev=False,
    )
    parser.add_argument("mode", choices=("status", "create"))
    parser.add_argument("--load-balancer-arn", required=True, help="exact project ALB ARN")
    parser.add_argument("--target-group-arn", required=True, help="exact attached project target group ARN")
    parser.add_argument("--cluster-arn", help="exact project ECS cluster ARN (requires --service-arn)")
    parser.add_argument("--service-arn", help="exact long-form ECS service ARN; enables the CPU alarm")
    parser.add_argument("--sns-topic-arn", help="create only: exact, ownership-tagged standard SNS topic ARN")
    parser.add_argument("--release-sha", help="create only: 40-hex deployed Git SHA (or RELEASE_SHA)")
    parser.add_argument("--region", default=os.getenv("AWS_REGION") or os.getenv("AWS_DEFAULT_REGION"),
                        help="AWS_REGION or AWS_DEFAULT_REGION by default; must match all ARNs")
    args = parser.parse_args()
    require(args.region and re.fullmatch(r"[a-z]{2}-(?:[a-z]+-)+[1-9][0-9]*", args.region),
            "Set AWS_REGION or pass --region")
    require(bool(args.cluster_arn) == bool(args.service_arn), "Supply both ECS ARNs or neither")
    require(args.mode == "create" or (args.sns_topic_arn is None and args.release_sha is None),
            "--sns-topic-arn and --release-sha require create")
    release = None
    if args.mode == "create":
        release = args.release_sha or os.getenv("RELEASE_SHA", "")
        require(re.fullmatch(r"[0-9a-fA-F]{40}", release), "Create requires a 40-hex deployed release SHA")

    prefix, elb_prefix, base_tags = project_inputs()
    app_tag = "perottino:application"
    app_name = "iron-meridian"  # Matches this app's deployment inventory and provisioning tags.
    require(base_tags.get(app_tag, app_name) == app_name, "Project tags conflict with the application")
    app_tags = {**base_tags, app_tag: app_name}
    region = args.region
    balancer, target_group = args.load_balancer_arn, args.target_group_arn
    name_pattern = r"(?P<name>[A-Za-z0-9-]{1,32})/(?P<id>[0-9a-f]{16})"
    lb_account, lb_resource, _ = resource_arn(
        balancer, "elasticloadbalancing", f"loadbalancer/app/{name_pattern}", region, elb_prefix)
    tg_account, tg_resource, tg_parts = resource_arn(
        target_group, "elasticloadbalancing", f"targetgroup/{name_pattern}", region, elb_prefix)

    cluster, service = args.cluster_arn, args.service_arn
    accounts = [lb_account, tg_account]
    if cluster:
        c_account, _, c_parts = resource_arn(
            cluster, "ecs", r"cluster/(?P<name>[A-Za-z0-9_-]{1,255})", region, prefix)
        s_account, _, s_parts = resource_arn(
            service, "ecs", r"service/(?P<cluster>[A-Za-z0-9_-]{1,255})/(?P<name>[A-Za-z0-9_-]{1,255})",
            region, prefix)
        require(s_parts["cluster"] == c_parts["name"], "ECS service ARN does not use the exact cluster")
        accounts.extend((c_account, s_account))
    if args.sns_topic_arn is not None:
        sns_account, _, _ = resource_arn(
            args.sns_topic_arn, "sns", r"(?P<name>[A-Za-z0-9_-]{1,256})", region, prefix)
        accounts.append(sns_account)
    require(len(set(accounts)) == 1, "Resource ARNs do not share one AWS account")

    aws = AWS(region)
    identity = aws.call("sts", "get-caller-identity", target="current task identity")
    account = identity.get("Account")
    require(account == lb_account, "Resource account does not match current task identity")
    caller = identity.get("Arn", "")
    require(re.fullmatch(rf"arn:aws:(?:sts|iam)::{account}:[A-Za-z0-9_/+=,.@-]+", caller),
            "Invalid task identity ARN")
    aws.caller = caller

    lb = exact(aws.call("elbv2", "describe-load-balancers", "--load-balancer-arns", balancer,
                        target=balancer)["LoadBalancers"], "LoadBalancerArn", balancer)
    require(lb.get("Type") == "application" and lb.get("Scheme") == "internet-facing",
            "Expected an internet-facing Application Load Balancer")
    tg = exact(aws.call("elbv2", "describe-target-groups", "--target-group-arns", target_group,
                        target=target_group)["TargetGroups"], "TargetGroupArn", target_group)
    require(tg.get("LoadBalancerArns") == [balancer], "Target group is not attached solely to the exact ALB")
    descriptions = aws.call("elbv2", "describe-tags", "--resource-arns", balancer, target_group,
                            target=f"{balancer}, {target_group}")["TagDescriptions"]
    require(len(descriptions) == 2, "Expected both ELB tag descriptions")
    for arn in (balancer, target_group):
        row = exact([row for row in descriptions if row.get("ResourceArn") == arn], "ResourceArn", arn)
        owned(row["Tags"], app_tags, arn)

    if cluster:
        data = aws.call("ecs", "describe-clusters", "--clusters", cluster, "--include", "TAGS", target=cluster)
        require(not data.get("failures"), "ECS did not describe the exact cluster")
        row = exact(data["clusters"], "clusterArn", cluster)
        require(row.get("status") == "ACTIVE", "ECS cluster must be active")
        owned(row.get("tags", []), app_tags, cluster)
        data = aws.call("ecs", "describe-services", "--cluster", cluster, "--services", service,
                        "--include", "TAGS", target=service)
        require(not data.get("failures"), "ECS did not describe the exact service")
        row = exact(data["services"], "serviceArn", service)
        require(row.get("status") == "ACTIVE" and row.get("clusterArn") == cluster and
                any(lb.get("targetGroupArn") == target_group for lb in row.get("loadBalancers", [])),
                "ECS service must be active and attached to the exact cluster and target group")
        owned(row.get("tags", []), app_tags, service)

    topic = args.sns_topic_arn
    if topic:
        owned(aws.call("sns", "list-tags-for-resource", "--resource-arn", topic, target=topic)["Tags"],
              base_tags, topic)

    # Per-target-group-generation names avoid touching similarly named resources.
    stem = f"{prefix}mon-{tg_parts['name']}-{tg_parts['id']}"
    lb_dimension = {"LoadBalancer": lb_resource.removeprefix("loadbalancer/")}
    tg_dimensions = {**lb_dimension, "TargetGroup": tg_resource}
    less = "LessThanOrEqualToThreshold"
    greater = "GreaterThanOrEqualToThreshold"
    specs = [
        # Maximum = 0 means every reporting node saw zero healthy targets.
        # With no registered targets, no samples may be emitted at all.
        ("no-healthy-targets", "HealthyHostCount", "AWS/ApplicationELB", tg_dimensions,
         "Maximum", less, 0, 60, 2, "breaching"),
        ("elb-5xx", "HTTPCode_ELB_5XX_Count", "AWS/ApplicationELB", lb_dimension,
         "Sum", greater, 5, 60, 2, "notBreaching"),
        ("target-5xx", "HTTPCode_Target_5XX_Count", "AWS/ApplicationELB", tg_dimensions,
         "Sum", greater, 5, 60, 2, "notBreaching"),
    ]
    if cluster:
        specs.append(("ecs-high-cpu", "CPUUtilization", "AWS/ECS",
                      {"ClusterName": c_parts["name"], "ServiceName": s_parts["name"]},
                      "Average", greater, 85, 300, 3, "notBreaching"))
    configs = {f"{stem}-{suffix}": alarm_config(f"{stem}-{suffix}", *spec, topic)
               for suffix, *spec in specs}
    require(all(len(name) <= 255 for name in configs), "Monitor alarm names exceed CloudWatch limits")

    existing = inspect_alarms(aws, configs, account, app_tags)
    if args.mode == "status":
        for name in configs:
            alarm = existing.get(name)
            state = alarm["StateValue"] if alarm else "ABSENT"
            require(state in ("OK", "ALARM", "INSUFFICIENT_DATA", "ABSENT"), "Unexpected alarm state")
            actions = ("enabled" if alarm["ActionsEnabled"] else "disabled") if alarm else "n/a"
            print(f"{name}\t{state}\tactions={actions}")
        return

    # Check every expected name before the first write; matching alarms are a no-op.
    # A tagged alarm with a different config requires deliberate manual reconciliation.
    for name, alarm in existing.items():
        require(same_config(alarm, configs[name]), f"Existing alarm config differs; not changing {name}")
        print(f"Unchanged: {name}", flush=True)

    release_tag = "perottino:release-sha"
    require(app_tags.get(release_tag, release.lower()) == release.lower(),
            "Explicit release SHA conflicts with the base tags")
    create_tags = {**app_tags, release_tag: release.lower()}
    tags = [{"Key": key, "Value": value} for key, value in sorted(create_tags.items())]
    for name, config in configs.items():
        if name in existing:
            continue
        require(not inspect_alarms(aws, {name: config}, account, app_tags),
                f"Alarm appeared during preflight; not changing {name}")
        aws.call("cloudwatch", "put-metric-alarm",
                 target=f"arn:aws:cloudwatch:{region}:{account}:alarm:{name}",
                 payload={**config, "Tags": tags})
        print(f"Put accepted: {name}", flush=True)

    verified = inspect_alarms(aws, configs, account, app_tags)
    require(set(verified) == set(configs) and all(same_config(verified[n], configs[n]) for n in configs),
            "Alarm configuration not yet verified; run status and reconcile before retrying")
    print(f"Verified {len(configs)} alarm configurations and ownership tags.")


try:
    main()
except Refusal as error:
    sys.exit(f"monitor: {error}")
except (KeyError, TypeError, AttributeError, ValueError):
    sys.exit("monitor: unexpected AWS response; reconcile state before retrying")
PY
