# Flux Ridge infrastructure cost model

**Budget $36.39 per 730-hour month before traffic, storage, logs, DNS queries, and identity.** This is an AWS `us-east-1` (N. Virginia) on-demand estimate, in USD before tax, checked against AWS public pricing on 2026-12-17. It assumes one Linux/x86_64 ECS Fargate task, one internet-facing **IPv4** Application Load Balancer in exactly two Availability Zones, and the existing wildcard certificate and hosted zone. No discounts, credits, or free allowances are assumed in the base estimate. A two-AZ ALB does not make the single game task highly available.

## Always-on baseline

| Component | Rate and assumption | Per hour | 730 hours |
|---|---|---:|---:|
| Fargate CPU | 0.25 vCPU × $0.04048/vCPU-hour | $0.0101200 | $7.387600 |
| Fargate memory | 0.5 GB × $0.004445/GB-hour | $0.0022225 | $1.622425 |
| Fargate ephemeral storage | Default 20 GiB included; additional configured storage is $0.000111 per GB-hour | $0 | $0 |
| Task public IPv4 | 1 × $0.005/address-hour | $0.0050000 | $3.650000 |
| ALB running time | $0.0225 per ALB-hour or partial hour, **once per ALB**, not per AZ | $0.0225000 | $16.425000 |
| ALB public IPv4 | Budget 2 × $0.005/address-hour, one per enabled AZ at low load | $0.0100000 | $7.300000 |
| **Minimum planning subtotal** | **One task, one ALB, three public IPv4 addresses** | **$0.0498425** | **$36.385025** |

Actual calendar hours vary: 720 hours is $35.886600; 744 hours is $37.082820. Two ALB addresses are a **likely minimum, not a cap**: model the service-managed ALB addresses by actual address-hours as ELB scales or replaces nodes. Each additional address held for 730 hours costs $3.65. No NAT Gateway, interface endpoints, paid IPAM, public IPv4 block, or separately reserved ALB capacity is assumed. VPC, public subnets, route tables, security groups, and the internet gateway have no separate hourly line in this design.

Sources: [Fargate pricing](https://aws.amazon.com/fargate/pricing/) and [20 GiB task storage](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-task-storage.html) ([regional Fargate offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-1/index.json)); [ELB pricing](https://aws.amazon.com/elasticloadbalancing/pricing/) ([regional ELB offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSELB/current/us-east-1/index.json)); [VPC public IPv4 pricing](https://aws.amazon.com/vpc/pricing/) ([regional VPC offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonVPC/current/us-east-1/index.json)); [ALB subnet, node address and scaling behavior](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/application-load-balancers.html); [internet gateway pricing](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html).

## HTTPS and WSS traffic

**ALB capacity: $0.008 per LCU-hour, in addition to the ALB-hour.** For a steady hour, estimate fractional LCUs with the **largest**, not the sum, of these dimensions (for bursts, calculate over shorter intervals or use metered usage):

| Dimension | Planning calculation for the HTTPS listener and Fargate IP target |
|---|---|
| New connections | Average new connections/sec ÷ 25; assumes certificate key at most RSA-2048 or ECDSA P-256 and no mTLS. Verify the existing certificate key before using this denominator. |
| Active connections | Average active connection count from minute samples ÷ 3,000, without mTLS. This is concurrency, not sessions or messages started per minute. |
| Processed bytes | Total ALB GB processed that hour ÷ 1 GB/hour for IP targets. Count both directions, including WSS frames and normal HTTPS (assets, API and upgrades). |
| Rules | Billable rule evaluations/sec ÷ 1,000. The first ten processed rules per request are free; this dimension is zero with at most ten configured rules. The HTTP upgrade request is routed once; later frames aren't HTTP requests. |

Add the LCU cost across hours instead of taking the maximum of four monthly averages. One sustained average LCU adds **$5.84** at 730 hours. CloudWatch ALB `NewConnectionCount` and `ActiveConnectionCount` cover both client and target legs, so don't assume these counts equal player count. Use `ProcessedBytes` (explicitly includes WebSocket traffic) and `ConsumedLCUs`, then reconcile usage against the bill. See [ELB pricing, ALB LCU dimensions and examples](https://aws.amazon.com/elasticloadbalancing/pricing/), [ALB listeners and WebSocket upgrades](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-listeners.html), and [ALB metric definitions](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-cloudwatch-metrics.html).

**Internet data transfer is a separate charge.** Inbound internet traffic is $0/GB. Outbound client data (WSS snapshots and HTTP responses/assets) uses aggregate internet DTO tiers: $0.09/GB for the first 10 TB beyond the allowance, $0.085/GB for the next 40 TB, $0.07/GB for the next 100 TB, and $0.05/GB beyond 150 TB. AWS provides 100 GB/month of eligible DTO free across services and Regions (excluding China and GovCloud); do not allocate all 100 GB to Flux Ridge without checking remaining allowance and account tier. At the first paid tier, with `D` billed-unit GB of project outbound traffic and `F` GB of allowance remaining, estimate `0.09 × max(0, D − F)`. Use outbound-only billable GB for this line, not bidirectional ALB `ProcessedBytes`. Do not add EC2 inter-AZ transfer for the ALB forwarding to its target across AZs: this ALB hop is exempt. Other cross-AZ, cross-region, or off-AWS traffic isn't assumed; price any added paths separately. See [EC2 data transfer pricing](https://aws.amazon.com/ec2/pricing/on-demand/), [regional AWS Data Transfer offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSDataTransfer/current/us-east-1/index.json), and [ELB FAQ, ALB cross-zone transfer](https://aws.amazon.com/elasticloadbalancing/faqs/).

## Storage, logs, and DNS

| Line | Incremental price and assumptions |
|---|---|
| Private ECR | **$0.10/GB-month** of stored image data, weighted by time retained. Budget observed registry storage, not uncompressed runtime disk or the sum of layer sizes if layers are shared. Push data transfer in and pulls from `us-east-1` Fargate are $0; external pulls or cross-region replication can add transfer. No paid scanning, signing, or archive/retrieval assumed. [ECR pricing](https://aws.amazon.com/ecr/pricing/) · [regional ECR offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECR/current/us-east-1/index.json) |
| CloudWatch Logs | Standard custom logs: **$0.50/GB ingested**, **$0.03/GB-month stored** (retained archive volume), **$0.005/GB scanned** by Logs Insights. Use actual ingestion, storage and scan volumes; retention reduces storage, not ingestion. AWS lists free usage for these dimensions; the estimate does not assume it remains available. No Container Insights, custom metric, alarm, dashboard, or ALB log delivery/storage charges included. [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/) · [regional CloudWatch offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonCloudWatch/current/us-east-1/index.json) |
| Existing ACM wildcard | **$0 incremental** for reuse of the existing public `us-east-1` certificate on the ACM-integrated ALB. No new certificate or additional ACM features. [ACM pricing](https://aws.amazon.com/certificate-manager/pricing/) |
| Existing Route 53 hosted zone; new CNAME | **$0 incremental zone fee**; no per-record fee if this record is within the first 10,000 records in the zone (otherwise $0.0015/record-month). Simple public CNAME: **$0.40/million authoritative standard queries** for the first billion/month, then **$0.20/million**. The ELB Alias A/AAAA exemption does **not** apply to a CNAME; resolver caching means queries aren't counted per HTTP request or WSS frame. No new hosted zone, registration, or Route 53 health check. [Route 53 pricing](https://aws.amazon.com/route53/pricing/) |

## Releases and spend controls

- **Keep one game world.** The app contract calls for stopping the old task before running its replacement. The release controller explicitly drains `desiredCount` to zero and waits for the old task and target to exit before starting the replacement at one; verify actual task transitions, downtime, and player reconnects. A configuration permitting two overlapping tasks (e.g. `100`/`200`) is **not** the baseline and can split the in-memory match. If overlap is intentionally used, one additional task plus its IPv4 costs **$0.0173425/hour-equivalent**: `$0.0123425 + $0.005`, or **$0.00289042 for 10 minutes** when compute and address overlap for the same duration. Meter compute and address lifetimes separately; Linux Fargate runs from image download through termination and public IPv4 runs while allocated, each metered per second with a 60-second minimum. Retries add their own usage; the same ALB and DNS do not get another fixed charge. [ECS deployment parameters](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/service_definition_parameters.html) · [Fargate](https://aws.amazon.com/fargate/pricing/) · [VPC](https://aws.amazon.com/vpc/pricing/)
- **Constrain recurring spend.** Keep desired count at one and ALB LCU reservation off unless requirements change. Retain cross-zone ALB forwarding for the one target. Confirm billed ALB address-hours using `PublicIPv4:InUseAddress` usage and scoped IP inventory where available; one DNS lookup isn't an address-hours audit. For a retired preview, deleting just the ECS task does not stop ALB or its IPv4 billing.
- **Measure before tuning.** Set a short explicit app log retention (e.g. 7 days), sample repetitive events, and never log per frame or log auth data. Use an ECR lifecycle policy that preserves the running and rollback digests. Track outbound payload bytes and ALB LCUs under realistic player counts; compact snapshots, cap connections, and back off/jitter reconnects. Retain a heartbeat faster than the ALB idle timeout without an unnecessarily high ping rate. Set budget alerts based on project usage where available; alerts don't enforce a hard cap.

**Illustrative arithmetic, not a forecast:** for 730 hours with the minimum IPv4 footprint, assume steady 0.30 GB/hour of ALB-processed traffic dominates the other LCU dimensions, 200 GB outbound internet traffic in the first paid tier, 0.50 GB-month in ECR, 1 GB of logs ingested and 0.10 GB-month retained (no Insights queries), and 100,000 standard DNS queries. With no overlap or unused allowances:

```text
Fixed       = 730 × (0.25 × 0.04048 + 0.5 × 0.004445 + 0.0225 + 3 × 0.005)
            = $36.385025
ALB LCU     = 730 × 0.30 × 0.008                 = $1.752
Internet    = 200 × 0.09                        = $18.00
ECR         = 0.50 × 0.10                       = $0.05
Logs        = 1 × 0.50 + 0.10 × 0.03            = $0.503
DNS         = 100,000 / 1,000,000 × 0.40         = $0.04
Total       = $56.730025 → $56.73
```

If all 100 GB of the DTO allowance is available at the same tier, subtract $9.00: **$47.73**, still before any CloudWatch allowance.

## Separate: identity costs

The identity owner budgets and validates **DynamoDB** (request units, data volume, indexes, backups/PITR, streams or exports as enabled) and **Cognito** (selected tier and billable MAUs, federation/M2M or additional features, and any email/SMS delivery). Neither is in the infrastructure totals above, and neither is assumed free. See [DynamoDB on-demand pricing](https://aws.amazon.com/dynamodb/pricing/on-demand/) and [Cognito pricing](https://aws.amazon.com/cognito/pricing/).
