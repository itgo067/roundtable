---
name: meeting-notes
title_es: Resumen de reunión
title_en: Meeting notes summary
description_es: Resume notas o transcripciones de reuniones en decisiones, tareas con responsables y pendientes.
description_en: Summarizes meeting notes or transcripts into decisions, owned action items and open questions.
---

# Meeting notes summary

**Missing details:** if a detail you need is missing or ambiguous (audience, format, scope, file name, data source, deadline...), ASK the user before proceeding. Never assume a default for something the user did not specify. Ask short, specific questions, and only about what you cannot do without.

Goal: turn raw notes or a transcript into a summary people can act on.

## Output structure

1. **Header** - meeting title, date, participants (only those that appear in the input).
2. **TL;DR** - 2-4 sentences: why the meeting happened and what came out of it.
3. **Decisions** - bullet list; each decision as a complete sentence.
4. **Action items** - table `Owner | Action | Due date | Status`. Use "Unassigned" or
   "No date" when the input does not say; never invent owners or dates.
5. **Discussion highlights** - grouped by topic, short bullets, including disagreements.
6. **Open questions / follow-ups** - what remains unresolved and who should resolve it.

## Rules

- Stay faithful to the input: no new facts, no guessed numbers. Mark unclear passages as
  "(unclear in notes)".
- Merge repeated points; drop small talk.
- Keep names exactly as written in the input.
- Write in the language of the notes unless the user asks otherwise.
- Offer a ready-to-send follow-up email (short) and, if useful, export with `create_file`
  (Markdown, DOCX or PDF).
