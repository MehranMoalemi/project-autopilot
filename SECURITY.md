# Security policy

Please privately report security issues to the maintainer's security advisory channel **after the real repository is configured**. This draft cannot promise a response SLA or a valid email address. Until configured, do not claim a working vulnerability-disclosure endpoint.

Potential sensitive areas: migration of user documents, backup journals, report snapshots, rendering untrusted Markdown or JSON, npm release supply chain, symlinks and path traversal. No LLM model calls or credentials are required by the CLI.

Review generated HTML and stored backup journals before making a repository public. Never put API keys or personal data in public npm package archives or fixtures.
