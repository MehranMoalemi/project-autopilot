# Publishing to public npm — release checklist

This package has **not been published** by ChatGPT. Name `project-autopilot-docs-cli` is a placeholder for an unverified npm namespace; `@your-org/project-autopilot` works if you own the npm scope. Do not copy fictional repository URLs or pretend to have registered a namespace.

1. Choose and confirm package name/scope ownership. Update `package.json` name, maintainers, repository homepage, bugs, author and security contacts. Ensure README installation commands use that name.
2. Create public GitHub repository, license and contribution policy. Do not commit proprietary Master Prompts, API keys, generated project reports, private documentation or user-specific backups.
3. Run `npm run verify`. It runs the suite, static checks and Privacy Gate before inspecting the npm file list with `npm pack --ignore-scripts --dry-run`. This flag is scoped to local inspection. Use normal lifecycle scripts for official packing and publication so prepack runs its mandatory checks. Run local-install integration tests (new and legacy repo fixtures) from the exact `.tgz` and check `npx --no-install autopilot --help` (or `autopilot help`).
4. Review privacy, XSS, Windows paths, symlink protections and rollback safety. Run CI on Linux/macOS/Windows, Node 20/22/24. Exercise a genuine existing v2.4 project copy with different registry shapes before claiming broad compatibility.
5. Publish beta with authenticated npm account: `npm publish --access public --tag beta`. Check `npm view <name> versions --json`. Publish stable later after wider beta verification; never reuse an existing name+version.
6. Configure npm Trusted Publishing (GitHub Actions/GitLab CI) with actual repository and identities. With a matching repository URL and supported workflow, npm can attach provenance attestation. Do not put long-lived npm tokens in public CI when trusted publishing is possible. See current [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/).
7. On each release, bump version, add migration step/tests for *any* intentional changes to canonical file schemas, update changelog, run rollback tests, publish the package and update project policies via `autopilot update`.
8. For supported direct npm dependencies, use `autopilot upgrade --dry-run` and then `autopilot upgrade`. Review release notes and the private recovery journal if a stage fails; npm and managed-file rollback remain separate.

**No `postinstall` scripts** are used: package installation itself never modifies the developer's repository. All project writes require explicit CLI commands.
