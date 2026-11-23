# Change and release workflow

User instruction recorded on 2026-11-23:

- Make changes on a feature/fix branch and open a pull request. Do not push changes directly to `main` or another default branch.
- Review the actual GitHub Actions results, including browser tests, before reporting that checks pass. Local or production smoke tests do not replace CI.
- Wait for the user's explicit approval of the reviewed PR before merging or deploying changes to production. Earlier broad deployment authorization does not override this requirement.
- Keep fixes reviewable and scoped. Do not bypass failing checks, weaken assertions, or modify production while investigating a CI failure.
