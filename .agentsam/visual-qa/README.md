# Responsive visual QA

This repository's editable run configuration uses the shared PrimeTech workflow collection and covers phone, tablet, laptop, desktop and ultrawide profiles.

Run from the repository root after installing Playwright and its Chromium browser:

```bash
npx primetech-visual-qa --config .agentsam/visual-qa/config.json
```

For authenticated routes, create an approved Playwright storage-state file locally and pass it with `--storage-state .agentsam/visual-qa/storage-state.json`. Storage state is intentionally ignored by Git because it contains session credentials.

Evidence is written under `.agentsam/visual-qa/runs/`. Approved visual baselines belong under `.agentsam/visual-qa/baselines/`; review and commit them deliberately. The runner never promotes or overwrites baselines automatically.
