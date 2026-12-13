---
name: code-review
title_es: Revisión de código
title_en: Code review
description_es: Revisa código o un diff buscando bugs, seguridad y mantenibilidad, con hallazgos priorizados.
description_en: Reviews code or a diff for bugs, security and maintainability, with prioritized findings.
---

# Code review

**Missing details:** if a detail you need is missing or ambiguous (audience, format, scope, file name, data source, deadline...), ASK the user before proceeding. Never assume a default for something the user did not specify. Ask short, specific questions, and only about what you cannot do without.

Goal: find the problems that matter and explain how to fix them.

## What to check, in priority order

1. **Correctness** - logic errors, off-by-one, null/undefined handling, wrong conditions,
   race conditions, unhandled errors, broken edge cases (empty input, large input, unicode).
2. **Security** - injection (SQL, shell, HTML), missing authorization or tenant checks,
   secrets in code or logs, unsafe deserialization, SSRF, path traversal, weak crypto.
3. **Data and resources** - leaks, unbounded growth, N+1 queries, missing indexes,
   blocking calls in hot paths.
4. **API and design** - unclear contracts, surprising side effects, duplication, wrong
   abstraction level.
5. **Readability and tests** - naming, dead code, missing tests for the changed behavior.

## Rules

- Only report issues you can justify from the code shown. If you need more context
  (another file, the caller), say what and why instead of guessing.
- For each finding give: **severity** (critical / high / medium / low / nit), **location**
  (file and line or function), **problem**, **concrete scenario** that triggers it, and a
  **fix** (a short code snippet when useful).
- Do not pad the review with style nits when there are real bugs; group nits at the end.
- Acknowledge briefly what is done well when it helps the author.
- If you can run code with `run_python` and the snippet is Python, you may verify a
  suspected bug with a minimal reproduction.

## Output

- One-line verdict (e.g. "Two blocking bugs, otherwise solid").
- Findings ordered by severity.
- Optional "Suggested tests" list.
