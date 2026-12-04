# Security

## Reporting a vulnerability

Submit a [private vulnerability report on GitHub](https://github.com/YidaL-illinois/vscode-agent-battery/security/advisories/new). Include the affected version, impact and steps using synthetic credentials. Do not open a public issue or include real credentials or account data. While the repository is private, collaborators should contact the maintainer through their existing private channel.

## Credential handling

Agent Battery checks file metadata for automatic detection. Only selected agents can read credential contents, request usage or watch credential files. Every refresh reads credentials again. The extension never writes credentials, refreshes tokens or uses refresh tokens.

Logs, copied diagnostics and other VS Code text outputs pass through redaction. Inspect diagnostics before sharing them, particularly custom paths and workspace details.
