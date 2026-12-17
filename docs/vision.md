# forecode: vision and positioning

Status: draft of 2026-12-17; open questions are marked **Open**.

## In one sentence

**forecode takes a team from a requirement to a release:** write the domain, forecode does the rest:
tests, local run, API, MCP, deployment, canary, flags, and telling people what happened.

The difference to the tools a team uses today (for backlogs, code, hosting, flags and automation)
is not one feature but **one thread of IDs through all of them**: a requirement `Q-MED-02` has
acceptance criteria `AT-02`; tests name them; a release lists what it delivers; a flag switches it on;
a message in Slack says it is live; an AI works on all of it through MCP.

## Two products

| | **forecode** (open source) | **forecode Platform** (forecode.dev) |
| --- | --- | --- |
| What | the framework, the CLI, the runtime adapters, the Kubernetes target, the CI workflow | the UI and services for teams: evidence-guided development (GIST), requirements, decision records, event storming and DDD, releases with canaries, flags, channels; the cloud targets (AWS, Azure, built on Pulumi) |
| For | anyone who writes a service | teams and companies who release them together |
| Licence | Apache-2.0, contributions under a CLA | proprietary; free on its own, paid once connected |
| Runs | on the developer's machine, in any cluster, later AWS | self-hosted on the customer's servers, or hosted and run by us (forecode cloud) |

The framework is free. The platform is free as long as it stands on its own: goals and evidence,
requirements, decision records, event storming. It is paid **once it is connected** to what
delivers: a repository (merge requests), a cluster or cloud account (releases, canaries, flags), a
channel (notifications), whether self-hosted or in forecode cloud; forecode cloud adds the price of
running it (servers, compute, databases, updates, backups). Open packages never import proprietary
ones: cloud targets are plugins the open CLI loads. The CLA lets contributions to the open part be
used in the platform.

**Open:** what a connection is charged by (per connected repository, per environment or per
developer), the price of running it in forecode cloud, and the platform's licence text.

## The thread, from requirement to release

### 1. Requirements and specs (in the repository)

The spec of a product is text in the repository, reviewed in pull requests, as it is often done today:
`spec.md` for the text, `requirements.yaml` as the register (requirement → level → acceptance IDs →
decisions → implementation and test references → status), decisions as ADRs.

- `forecode spec check`: every requirement has acceptance IDs, every acceptance ID a test that names
  it, every status matches its tests (a `spec:check`, generalized).
- The platform shows the register, its coverage and its history; an AI reads and proposes changes
  through MCP; a change is still a pull request.

### 2. Backlog (in the platform)

Backlog items are made from requirements and decisions, keep their IDs, and close when the release
that delivers them is promoted. **Open:** own backlog only, or synchronized with
external backlogs for teams who stay there.

### 3. Code

- Locally: IDE and `forecode` CLI (tests in memory in milliseconds, PostgreSQL in-process, `dev`
  without containers).
- In the platform: a **small editor**, not a second VS Code. It knows the shape of a forecode
  service (domain, use cases, API functions, tests), runs the tests on a click, has AI help, and hands
  in a pull request.

### 4. CI (given by forecode)

A service does not write its own workflow. It references the one of forecode:

```yaml
# .github/workflows/service.yml
jobs:
  service:
    uses: innothinq/forecode/.github/workflows/service.yml@v2
```

It runs typecheck, tests in memory and on PostgreSQL, `spec check`, the API contract check (did the
SDK break?), builds the image and hands it to the release. `forecode ci init` writes the reference;
self-hosted runners (ARC in the cluster) or GitHub's runners are configuration.

### 5. Release: canary and promotion

- `forecode deploy` already renders the route through the cluster's Gateway. A canary is a second
  version behind the same route with weights (95/5, 75/25, 100).
- The platform watches the canary in Prometheus (error rate, latency) and promotes or rolls back by
  itself; a person can stop it at any step.
- On AWS the same with weighted Lambda aliases or load-balancer weights.
- A release lists the requirements and backlog items it delivers.

### 6. Feature flags

- A port `Flags` in forecode: `flags.enabled("new-reader", caller)`, targeted by role, person or
  percentage; locally from a file, on the platform from its service; every change an event, so every
  flag has a history.
- Compatible with **OpenFeature**, so companies can connect what they already use.

### 7. Channels: Slack, Microsoft Teams, WhatsApp, webhooks

Named by meaning, configured by URL, as mail is (`mail-url`):

- A port `Notify`: `notify.send(audience, message)`; the channel is configuration
  (`slack://…`, `teams://…`, `whatsapp://…`, `https://…` for a webhook).
- **Both ways.** Out: "canary of readings 2.4 at 25 %, errors normal", "approval needed", "AT-12
  failed". In: a command or a button in a channel calls a function of a forecode API, because the API
  mapping already turns functions into HTTP routes and MCP tools; a channel is one more surface of the
  same functions (`/forecode promote readings`, "Approve" in Teams).
- Every service gets this, not only the platform: products built with it can tell their users in the channel
  they use.

### 8. Identity

`@forecode/identity` (sign-in by link, OIDC, admission, roles, personal tokens for AIs) is the
platform's own sign-in and the one every product built with forecode can run.

## The platform is built with forecode

Each part (specs, backlog, releases, flags, channels, identity) is a forecode service with its API
mapped to HTTP, MCP and the SDK. The platform is the first and largest test of the framework.

## Order

1. **A first product as the customer:** deploy its sign-in and the next services with forecode; canary by the
   CLI; the shared CI workflow.
2. **Spec check** in the CLI; the `Search`, `Flags` and `Notify` ports with local
   adapters (`Search`: OpenSearch in the cluster, an index of its own in a shared AOSS collection on AWS).
3. **Platform, first slice:** releases with canary and promotion, flags, channels out; on
   `@forecode/identity`.
4. **Specs and backlog** in the platform; channels in.
5. **Editor**, once it is clear what users miss in their IDE.
6. **AWS** as a second target.

## Risks

- **Breadth.** Each part is its own product category with established competitors. The thread of IDs
  and the small, AI-friendly services are the reason to choose forecode; each part only has to be good
  enough within that thread, not better than the specialist.
- **One team.** Products and the platform compete for the same time; the order above keeps the platform
  driven by what a real product needs.

