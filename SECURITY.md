# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 1.0.x   | :white_check_mark: |
| < 1.0   | :x:                |

## Reporting a Vulnerability

Keep reports private. Use the repository’s **Security** tab to submit a private vulnerability report if the option is available. Otherwise, contact the maintainer privately through a verified channel. Never include passwords, session tokens, real user records or private media in a report.

Include the affected feature, the impact and the steps needed to reproduce the problem with test data. Avoid posting these details in a public issue.

## Security Measures

### Authentication & Authorization
- Supabase Auth with JWT tokens
- Row Level Security (RLS) on all tables
- Role-based access control (USER, MANAGER, ADMIN)
- Automatic token refresh
- Secure password reset flow

### Data Protection
- HTTPS on Render and Supabase
- Signed URLs for private storage access
- Input validation on all endpoints
- File upload validation (type, size, MIME)
- No sensitive data in client bundle

### API Security
- CORS configured for specific origins
- API secret for AI service endpoints
- Rate limits on the frontend proxy and AI service
- Request size limits
- Structured error responses (no stack traces)

### Infrastructure
- Non-root Docker containers
- Health/readiness probes
- Secrets management via environment variables
- Regular dependency updates

## Operational limits

- Rate limiting uses per-process counters that reset when a service restarts.
- Annotations are temporary. Download them promptly after a scan finishes.
- Enable compromised-password screening in Supabase Auth if the project plan supports it.

## Best Practices for Users

1. **Use strong passwords** and enable 2FA when available
2. **Keep API secrets secure** - never commit to git
3. **Use HTTPS** - never expose services over HTTP
4. **Review permissions** - only grant necessary access
5. **Monitor usage** - check for unusual activity
6. **Update regularly** - pull latest security patches

## Protecting project files

Keep local environment files, user uploads, database backups, exported reports, and browser authentication state outside version control. Run `python scripts/security/secret_scan.py` before publishing changes. Inspect release assets separately, including model metadata and embedded paths.
