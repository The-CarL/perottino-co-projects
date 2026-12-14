# Private staging: deploy, verify, roll back

**Status:** runbook only. Jules owns hostname selection and provisioning coordination. Do not run the staging steps without his approval. No domain purchase, broader worker access, merge, or public launch. Until Jules approves an individual roster, only Jules and Noor may receive invites. The HTTPS login shell is reachable, but room and player data and live connections require invitation-derived sessions. If Jules requires network-private access too, stop and agree on the access layer before deployment.

## Preflight and handoff to the provisioner

Record the approved FQDN, zone owner, AWS account, `us-east-1` VPC/subnet/AZ, approved admin source CIDR and SSH key, instance and volume IDs, fixed public IPv4, expected PR head, and cost approval. Reuse the approved public subnet with existing internet routing; do not create a NAT gateway, load balancer, new zone, or extra IAM role for this plan. Use one Linux ARM64 `t4g.small` (standard CPU credits; monitor throttling), encrypted 8 GiB gp3 root and encrypted 8 GiB gp3 data volume with delete-on-termination disabled for data. Use an approved, patched ARM64 AMI and require IMDSv2. Apply the company naming prefix and required project tags on creation. Allow inbound 443 and 80 (ACME HTTP challenge/HTTPS redirect); allow SSH only from the approved operator CIDR. Leave port 3000 closed on the security group. Use the existing DNS zone and one A record pointing to the fixed address; check for conflicting A/AAAA records and certificate restrictions before editing.

### Minimum capabilities for the designated operator

This is a capability checklist, not a request to expand the engineering worker role. Split DNS from EC2 duties if different people own them. Use preselected resource IDs where available; some EC2 Describe actions require `Resource: "*"` and should be read-only with `aws:RequestedRegion` set to `us-east-1`.

| Scope | Capabilities for this plan |
| --- | --- |
| EC2 preflight and inspection | `ec2:DescribeImages`, `DescribeVpcs`, `DescribeSubnets`, `DescribeRouteTables`, `DescribeSecurityGroups`, `DescribeKeyPairs`, `DescribeInstances`, `DescribeInstanceStatus`, `DescribeVolumes`, `DescribeAddresses`, `DescribeSnapshots` (all with `ec2:` prefix). Omit lookups the infrastructure owner supplies and validates. |
| Host and storage | `ec2:RunInstances`, `CreateVolume`, `AttachVolume`, `CreateTags` (restrict tag-on-create and required tag values). Scope `RunInstances` to the approved AMI, subnet, security group and key pair, and project-created instances, network interfaces and volumes; require the selected instance type, IMDSv2 and EBS encryption in policy where supported or enforce them at the account level. Scope attachments to the staging instance and data volume. |
| Network | Prefer an existing staging security group and address. Only if needed, `ec2:CreateSecurityGroup` and `AuthorizeSecurityGroupIngress` for the dedicated group, and `ec2:AllocateAddress` / `AssociateAddress` for the staging address and host. If owner-managed resources are already configured, the provisioner doesn't need the create or rule-edit actions. |
| DNS owner | `route53:ListResourceRecordSets` on the known hosted zone; `route53:ChangeResourceRecordSets` on that zone restricted to the exact normalized hostname, type `A` and `UPSERT` (separately authorize `DELETE` if needed for cleanup); `route53:GetChange` to check propagation. No zone listing or registrar permissions when the zone ID is supplied. |
| Backup and restore | `ec2:CreateSnapshot` on the project data volume, `CreateTags` on snapshot creation, and `CreateVolume` from approved project snapshots plus `AttachVolume` for restore. `ec2:DeleteSnapshot` only on project snapshots for retention. App rollback on the same host requires no AWS API write. |

The deploy operator needs SSH and scoped host administration to install packages, configure services, and operate app/data files. No instance profile, `iam:PassRole`, Secrets Manager, or customer-managed KMS permissions are assumed; this uses the AWS-managed EBS key. If account standards require a different encryption key or access path, the infrastructure owner should validate that variant rather than expanding worker access. Keep teardown separate: if needed have the resource owner authorize scoped cleanup (terminate, detach/delete volume, disassociate/release address, remove dedicated group and DNS); preserve the data volume and approved backups until retention is agreed.

## Cost check (USD, 730 h/month, us-east-1)

| Item | Assumption | Monthly |
| --- | --- | ---: |
| EC2 Linux On-Demand | t4g.small, $0.0168/h, standard credits | $12.26 |
| gp3 volumes | 8 GiB root + 8 GiB data at $0.08/GB-month; baseline IOPS/throughput | $1.28 |
| Public IPv4 | One in-use Elastic IP at $0.005/h | $3.65 |
| EBS snapshots | Budget 8 GB-month of billed snapshot data at $0.05/GB-month | $0.40 |
| DNS and TLS | Existing zone; allow $0.01 for up to 25k standard queries at $0.40/million; ACME certificate $0 | $0.01 |
| Transfer and logs | Up to 5 GB/month internet egress and room within AWS's shared 100 GB/month free allowance; local rotated logs | $0.00 |
| **Estimated incremental total** | Before tax, no credits or discounts | **$17.60** |

This is a planning estimate, not a bill or a capacity result. Snapshots charge for stored blocks, not the provisioned capacity; retain one recent recovery point initially and monitor usage. Existing zone fees are sunk; no new zone or domain is assumed. If the account's free transfer allowance is exhausted, 5 GB at $0.09/GB adds about $0.45. Flag any projected total above $20 before spending, including retained snapshots, prolonged idle IPv4, and any account-required add-ons. Compute, gp3 and snapshot rates checked against the AWS regional price list published 2026-12-11. References: [regional AWS EC2 price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/us-east-1/index.csv), [EBS](https://aws.amazon.com/ebs/pricing/), [VPC public IPv4](https://aws.amazon.com/vpc/pricing/), [EC2 data transfer](https://aws.amazon.com/ec2/pricing/on-demand/), [Route 53](https://aws.amazon.com/route53/pricing/).

## Deployment (after approval only)

1. Verify the exact draft PR head. On a Linux ARM64 builder with Node 24 pinned and recorded, check out that full SHA and run `npm ci && npm test` in `perottino-games`. Build an artifact with `dist/`, `public/`, `package.json`, and `package-lock.json`; record the SHA-256 of the archive and copy it over the approved SSH path. Verify the checksum on the host. Do not store GitHub or AWS credentials on the instance. Extract to `/opt/plot/releases/<full-sha>` and run `npm ci --omit=dev` there with the recorded Node/npm version. Keep artifacts and releases immutable after preparation.
2. Mount the dedicated data filesystem at `/var/lib/plot` using its filesystem UUID in `/etc/fstab`; verify with `findmnt --mountpoint /var/lib/plot`. Format only a verified new, empty volume. Give a dedicated unprivileged `plot` user ownership of the data directory, not the releases. Install Node 24 at a stable path (example below) and Caddy and `sqlite3` from approved repositories and record versions. Keep a root-owned `0600` `/etc/plot.env` with `PORT=3000`, `PLOT_DB=/var/lib/plot/plot.sqlite`, `PLOT_ORIGIN=https://<approved-hostname>`, a random 32-byte hex `PLOT_SESSION_KEY`, and `PLOT_INVITES` containing exactly two distinct random 32-byte hex invites. Transfer invites individually through an approved confidential channel; never put them in `?query` URLs, shell arguments, Git or run logs. Keep a protected copy of the session configuration via the company's approved secret-handling process; seat identity depends on it.
3. For the first deploy, make `/opt/plot/current` a symlink to the verified release. For updates, use the backup procedure below first; with the app stopped, prepare a temporary symlink in `/opt/plot`, then `mv -Tf` it over `current` on the same filesystem. Record both SHAs. Use the following unit with the actual pinned Node binary path. Run `systemd-analyze verify` on the installed unit before enabling it.

```ini
[Unit]
Description=Pass the Plot private staging
After=network.target
RequiresMountsFor=/var/lib/plot
ConditionPathIsMountPoint=/var/lib/plot

[Service]
User=plot
Group=plot
WorkingDirectory=/opt/plot/current
EnvironmentFile=/etc/plot.env
ExecStart=/opt/node24/bin/node dist/src/main.js
Restart=on-failure
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/var/lib/plot

[Install]
WantedBy=multi-user.target
```

4. Configure Caddy with the approved hostname (not a catch-all) and no request logging of session material. Caddy handles WebSocket upgrades and preserves the browser Origin. Validate with `caddy validate --config /etc/caddy/Caddyfile`; start or reload it after the DNS A record points to the approved IPv4 and ports are open.

```caddyfile
<approved-hostname> {
    reverse_proxy 127.0.0.1:3000
}
```

5. Reload systemd after adding the unit (`systemctl daemon-reload`) and enable/start `plot` once the data mount and environment file are in place. Verify the data mount, correct `current` target, `systemctl is-active plot caddy`, loopback-only listener on 3000, DNS from a second resolver, and valid HTTPS trust/hostname on both device platforms. Verify `/session` without a session and an unauthenticated `/live` upgrade are rejected; a room link or QR never grants access on its own. Exercise one approved sign-in per person and see that they join the same lobby without sharing a credential. Two approvals are **not** enough to start a three-player round: finish full on-host round/device acceptance only after roster approval. Check local journal rotation and disk use; keep the initial access list unchanged. Record results, instance ID, region, URL (no secrets), SHA and checksum. If any restriction fails, stop the app or close ingress before investigating.

## Backup and rollback

Before replacing a release, record the current symlink target and release checksum. Decide if the previous binary can safely read the new release's SQLite schema/state; if not known, plan a restore and agree on the loss of post-backup changes before deployment. Pause testing and stop `plot`. Use SQLite's backup API through its CLI, not a raw copy of a WAL database; run as an authorized operator and keep backups private (`umask 077`).

```sh
# Service stopped, data mount confirmed, use a fresh timestamp in place of STAMP.
sqlite3 /var/lib/plot/plot.sqlite '.backup /var/lib/plot/plot-STAMP.sqlite'
sqlite3 -readonly /var/lib/plot/plot-STAMP.sqlite 'PRAGMA integrity_check;'
# Require exactly "ok". Take a snapshot of the dedicated data volume while writes
# are stopped and verify it reaches completed state before an incompatible update.
```

For a compatible rollback, stop `plot`, atomically switch `/opt/plot/current` to the previous verified SHA (create a temporary symlink in `/opt/plot`, then `mv -Tf` over `current`), and restart. Preserve the database and session secrets. For incompatible rollback or corruption, stop `plot` and retain the failed database **and** its `-wal` and `-shm` sidecars as a set in a restricted quarantine directory. Restore a verified backup into a clean path with owner `plot` and mode `0600` before restart; do not pair the restored file with old sidecars. If the data volume itself failed, restore the snapshot to a new encrypted volume in the instance's AZ, verify the mount and update `/etc/fstab` before starting. Restore the matching protected session configuration if it was lost; don't rotate working keys for a binary rollback. Record any rooms or choices lost since the recovery point and notify Jules. If there's no known-good release, take staging offline; do not expose an unverified build.

After rollback verify the actual SHA, data mount, HTTPS, unauthenticated HTTP/WebSocket denial, approved sign-in and persisted lobby or seat recovery. Capture downtime and recovery-point time. Rehearse a compatible rollback and a restore onto a disposable database before any wider testing; don't overwrite the approved staging database for the drill.

## Physical handset run

Use the [device acceptance and stalled-round checklist](../README.md#physical-device-acceptance-after-staging-and-invites-are-approved). In the two-person gate, test HTTPS and link/QR/manual-code invite enforcement on physical iPhone Safari and Android Chrome without issuing extra invites. Once Jules approves 4–6 participants, run the full checklist, including a backgrounded/offline player after their submitted choice is confirmed, and a permanent dropout before submission. For each device record model, OS/browser versions, method, fresh session, time to join, room/round/seat and choice continuity, expected vs actual reveal, and outcome against the candidate SHA. Keep credentials and session cookies out of evidence. Do not treat desktop Chromium/WebKit automation as handset proof. Jules assigns an independent reviewer before release-candidate testing; no release sign-off is implied by this runbook.
