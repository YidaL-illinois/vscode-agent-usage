# Contributing

Use Node.js 22 or later, npm and VS Code 1.85 or later. Read the [project rules](AGENTS.md) and [specification](docs/SPEC.md) before changing a provider, the UI or the build.

## Develop and test

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked development tools. |
| `npm run compile` | Type-check and compile TypeScript into `out/`. |
| `npm test` | Compile and run the Node test suite with synthetic credentials and local HTTP fixtures. |
| `npm run icons` | Regenerate the battery and agent glyphs after an intentional icon change. |
| `npm run icons -- --check` | Compare generated assets and manifest entries byte for byte. |
| `npm run package` | Check icons, run tests, build the VSIX and verify its README links. |

Install a local build with `code --install-extension agent-battery-0.3.1.vsix`. Describe the user-visible change and the checks you ran in your pull request.

## Add a provider

1. Agree on the provider's credentials, usage endpoint and error states in the specification. Add its ID to `ProviderId`, the manifest selection enum and localized setting descriptions.
2. Implement the [Provider interface](src/core/types.ts) in `src/providers/<id>/`. Use only local provider modules, core types and Node built-ins. Hardcode the HTTPS endpoint. Support cancellation through credential reads and the request.
3. Keep detection to file metadata. Read fresh credentials only during an active fetch, register sensitive values and report the account before sending the request. Return watch targets for the UI to subscribe to. Leave credentials and token rotation to the agent.
4. Register the provider in [registry order](src/core/registry.ts). Add its label, localized error hints and any licensed icon. Keep status bar warnings in the two theme foreground colors.
5. Test parsing, missing credentials, account changes, cancellation and deselection. Inject a loopback HTTP request for network tests. Verify that deselected agents never read credentials, send requests or create watchers, and that diagnostics redact the synthetic secrets.

Keep runtime dependencies empty, use `node:https` for production HTTP, and keep VS Code imports out of core and provider modules. The full rules and the development dependency allowlist are in [AGENTS.md](AGENTS.md).
