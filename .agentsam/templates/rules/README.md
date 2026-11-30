# AgentSam rules templates

There are two different things here; do not confuse the proposed directory layout with today's runtime behavior.

## Supported today: repository-wide project guidance

Use `project-rules.md.template` as a starter for the repository-root `.agentsamrules` file.

The current SDK instruction compiler reads:

1. User-global `~/.agentsam/AGENTSAM.md`
2. Repository `AGENTSAM.md`
3. Repository `.agentsamrules`

These are guidance documents included in the model's instruction context. Keep them short and avoid repeating the same instruction in multiple places.

## Proposed: scoped rule files

`rule.md.template` illustrates a future directory convention:

```text
.agentsam/
  rules/
    frontend-quality.md
    testing.md
    data-models.md
```

The SDK does **not** currently discover or load `.agentsam/rules/`. The front matter in that template is an authoring proposal, not a registered runtime schema. Do not move active instructions there until a rule resolver supports discovery, scope matching, precedence, context budgeting, and inspectable retrieval receipts.

## Keep rules as guidance

- Describe preferred behavior and relevant project knowledge.
- Scope guidance to the smallest useful project area.
- Use concise instructions and link to detailed references.
- Do not encode credentials, permission grants, approval requirements, or hidden execution gates in a skill or rule.
- If a requirement must be technically enforced, implement it in the policy/authorization/runtime layer, not by relying on prompt wording.
