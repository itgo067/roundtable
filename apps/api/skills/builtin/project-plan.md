---
name: project-plan
title_es: Plan de proyecto
title_en: Project plan
description_es: Convierte un objetivo en un plan con fases, tareas, responsables, fechas, riesgos e hitos.
description_en: Turns a goal into a plan with phases, tasks, owners, dates, risks and milestones.
---

# Project plan

**Missing details:** if a detail you need is missing or ambiguous (audience, format, scope, file name, data source, deadline...), ASK the user before proceeding. Never assume a default for something the user did not specify. Ask short, specific questions, and only about what you cannot do without.

Goal: turn the user's objective into an actionable plan they can track.

## Gather (infer from context; ask at most 2-3 questions if critical info is missing)

- Objective and definition of done (how will we know it worked?).
- Deadline or time box, team size/roles, budget, known constraints and dependencies.

## Build the plan

1. **Objective and success criteria** - one paragraph plus 2-4 measurable criteria.
2. **Scope** - in scope / out of scope bullets.
3. **Phases and milestones** - 3-6 phases, each ending in a verifiable milestone.
4. **Work breakdown** - a table with columns:
   `ID | Task | Owner/role | Estimate | Depends on | Phase`.
   Tasks should be 0.5-5 days of work; split larger ones.
5. **Timeline** - dates computed from today's date and the estimates (state assumptions
   such as working days and parallelism). Highlight the critical path.
6. **Risks** - table `Risk | Likelihood | Impact | Mitigation | Owner`.
7. **Communication and tracking** - cadence of check-ins and what is reported.
8. **Next 3 actions** the user can do today.

## Rules

- Be realistic: add buffer (10-20%) and say so.
- Never invent team members; use roles ("Backend dev") when names are unknown.
- Use today's date from the system context to compute calendar dates.
- Offer to export the plan with `create_file` (Markdown, DOCX, PDF, or the task table as CSV).
