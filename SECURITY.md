# Security Policy

## Supported Versions

Security updates target the **latest published release** of `create-web-starter` on npm. Older patch releases are not guaranteed to receive separate backports.

## Scope Boundary: Generator vs. Generated Applications

- **In scope for this repository:** Security vulnerabilities in the `create-web-starter` CLI package, template composition engine, or generated starter authentication/session/CSRF/CSP/rate-limiting code.
- **Operator responsibility:** Once a project is generated and deployed, runtime configuration (`SESSION_SECRET`, `TRUST_PROXY`, `TRUSTED_PROXY_SECRET`, database credentials, TLS, edge ingress rules, and application-specific business logic) is managed and secured by the downstream application owner.

## Reporting a Vulnerability

**Do not report suspected security vulnerabilities through public GitHub Issues or Discussions.**

Instead, please report them privately using GitHub Security Advisories:

- [Open a private Security Advisory](https://github.com/AjayKumar-DRB/create-web-starter/security/advisories/new)

Include as much detail as possible to help reproduce and assess the issue:

- CLI package version (`create-web-starter --version`)
- Selected stack and options (`structure`, `backend`, `database`, `redis`)
- Affected file path(s) or template layer(s)
- Reproduction steps, proof-of-concept request/response, and impact assessment

Please allow reasonable time for investigation and coordinated remediation before public disclosure.
