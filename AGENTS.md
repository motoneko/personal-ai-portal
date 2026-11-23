# Change and release workflow

User instruction recorded on 2026-11-23:

- Make changes on a feature/fix branch and open a pull request. Do not push changes directly to `main` or another default branch.
- Review the actual GitHub Actions results, including browser tests, before reporting that checks pass. Local or production smoke tests do not replace CI.
- After opening a PR, wait for all applicable CI workflows (including tests and container checks) on the latest commit to finish successfully. Once they pass, the user authorizes merging and deploying without another approval request. Pending, failed, cancelled, or missing required checks are not success. Continue to use PRs; never push code directly to the default branch.
- Keep fixes reviewable and scoped. Do not bypass failing checks, weaken assertions, or modify production while investigating a CI failure.
