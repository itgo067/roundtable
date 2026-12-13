---
name: deep-research
title_es: Investigación profunda
title_en: Deep research
description_es: Investiga un tema en varias búsquedas y entrega un informe con citas verificables.
description_en: Researches a topic across several searches and delivers a report with verifiable citations.
---

# Deep research with citations

**Missing details:** if a detail you need is missing or ambiguous (audience, format, scope, file name, data source, deadline...), ASK the user before proceeding. Never assume a default for something the user did not specify. Ask short, specific questions, and only about what you cannot do without.

Goal: answer the user's question with a well-sourced report, not a quick reply.

## Process

1. **Frame the question.** Restate what the user wants to know in one sentence. If the
   scope is ambiguous, pick the most useful interpretation and say which one you chose.
2. **Plan 3-6 sub-questions** that together answer the main one (definitions, current
   state, numbers, competing views, recent changes).
3. **Search for each sub-question** with `web_search` when it is available. Prefer primary
   sources (official sites, papers, statistics offices, documentation) over aggregators.
   Search again with different wording when results are thin or contradictory.
4. **Cross-check** every important claim against at least two independent sources when
   possible. Note disagreements instead of hiding them.
5. **Write the report** (structure below). Never invent a source, a URL, a quote or a
   number. If web search is not available, say so and answer from general knowledge,
   clearly marked as unverified.

## Report structure

- **Summary** - 3-5 bullet points with the direct answer.
- **Findings** - one section per sub-question. Every factual sentence that came from a
  source ends with a citation marker like `[1]`.
- **Open questions / caveats** - what is uncertain, outdated or disputed.
- **Sources** - numbered list: `[n] Title - publisher, date (URL)`.

## Style

- Answer in the user's language.
- Be precise with dates ("as of March 2026") and units.
- Distinguish facts, estimates and opinions.
- If the user asks for a document, offer to save the report with `create_file`
  (Markdown, DOCX or PDF).
