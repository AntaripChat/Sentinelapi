# Security

SentinelAPI is in development and has no supported release yet. Do not use it with real customer data.

## Reporting a problem

Please do not open a public issue for a vulnerability. Use private vulnerability reporting on the repository once it is published. Until then, contact the repository owner directly.

## How the project is protected

See the [threat model](docs/security/11-threat-model.md). In short:

- The application connects to PostgreSQL with a role that cannot bypass tenant isolation or change tables.
- Secrets live in the environment. `.env` is ignored by Git and created with random values.
- Containers run as a non-root user, without extra privileges. Backend file systems are read-only.
- CI checks dependencies, images and the code for known vulnerabilities and leaked secrets.
