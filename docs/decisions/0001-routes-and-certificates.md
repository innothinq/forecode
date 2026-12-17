# 0001 Routes and certificates: the service says where, the target says how

Status: accepted, 2026-12-17 (Kubernetes implemented; AWS planned).

## Context

A service has to be reached under a host, a host and a path, or several; old hosts redirect to new
ones; every route needs TLS. Until now the hostnames were in the service, but listeners and
certificates were added by hand to the platform's shared gateway, per service. On AWS the same is
done with other services (ALB or CloudFront, ACM, Route 53), and in companies with a landing zone a
team may not create these at all: the platform team offers them as Service Catalog products.

## Decision

Three levels, each with one owner:

1. **The service says where it is reached** (`forecode.service.ts`), the same for every target:

   ```ts
   defineService({
     name: "accounts",
     routes: ["accounts.example.com", "example.org/accounts"], // a host, or a host and a path
     redirects: { "www.example.org": "example.org" },        // 301, path and query kept
     keepPaths: false,                                 // default: under a path the service sees "/"
   });
   ```

   TLS is never configured; every route has it. DNS is not part of the service.

2. **The target says how** (the adapter, with the target's configuration):

   | | Kubernetes | AWS |
   | --- | --- | --- |
   | Host and path | HTTPRoute per host (PathPrefix, URLRewrite) | ALB listener rules, or CloudFront behaviours |
   | Certificate | the service's own Gateway, a listener per host; cert-manager issues by annotation | ACM, DNS-validated |
   | Redirect | HTTPRoute `RequestRedirect` | ALB redirect action |
   | Domain | outside forecode (a wildcard record, or by hand) | Route 53 records, when the zone is in the account |

3. **Each capability of a target has a provider**: `edge`, `certificates`, `domain`. Natively the
   adapter creates the resources; with a landing zone it provisions the platform team's Service
   Catalog product and uses its outputs (listener, certificate, record):

   ```ts
   // forecode.target.ts: the platform team's (or the forecode Platform's), never the service's
   export default awsTarget({
     account: "…",
     region: "eu-central-1",
     edge: serviceCatalog({ product: "prod-public-endpoint", version: "v3",
       parameters: (route) => ({ DomainName: route.host, PathPattern: route.path }) }),
     certificates: "edge", // the endpoint product brings its certificate
     domain: serviceCatalog({ product: "prod-dns-record", parameters: (route, edge) => ({ Name: route.host, Target: edge.dnsName }) }),
     // natively: edge: "alb", certificates: "acm", domain: "route53"
   });
   ```

   A service cannot tell whether its route went natively or through a product.

## Kubernetes, in detail

- Each service renders a `Gateway` in its namespace (class `traefik`, annotation
  `cert-manager.io/cluster-issuer`) with an HTTPS listener per host of its routes and redirects.
  cert-manager creates a `Certificate` per listener; the HTTP-01 challenge goes through the
  platform's shared gateway, whose http listener also redirects every host to https.
- One `HTTPRoute` per host, attached to that host's listener, so the paths of one host never match
  on another; one per redirect host.
- Several services may share a host with different paths: each has a listener and a certificate for
  it, the proxy merges the routes. Tested on a Talos cluster (Traefik 3.7, Gateway API 1.6):
  `fc-shared/a` and `fc-shared/b` reached two services, an unknown path gave 404, four certificates
  were issued, a redirect kept path and query.
- `ListenerSet` (Gateway API, standard since 1.5) would let a service add listeners to the shared
  gateway, but Traefik 3.7 does not support it; a Gateway per service needs nothing from the proxy
  beyond the standard.

## Consequences

- A new service, host or path needs no change in the infrastructure repository.
- Let's Encrypt limits apply per registered domain (50 certificates a week): enough for this
  platform; a wildcard certificate per platform domain (DNS-01) is the way out if it ever is not.
- The AWS adapter, its providers and the Service Catalog integration are part of the licensed AWS
  target.
