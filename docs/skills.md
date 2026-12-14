# Skills

A skill is a Markdown instruction pack the assistant loads on demand (an expert
playbook for one kind of task). The system prompt only carries a compact catalog
(name plus one line); the full text is fetched with the `load_skill` tool, which
keeps the prompt small. Ideas follow the MIT-licensed `deepseek-harness`
skill package; the code is a clean reimplementation.

## Built-in catalog

Files live in `apps/api/skills/builtin/*.md` (copied into the API image; override
the folder with `SKILLS_DIR`). Each file has front matter (`name`, `title_es`,
`title_en`, `description_es`, `description_en`) and the instructions as body.

| Name            | Purpose                                                  |
| --------------- | -------------------------------------------------------- |
| `deep-research` | Research with sources and citations                      |
| `draft-message` | Emails and messages with the right tone and length       |
| `code-review`   | Structured code review by severity                       |
| `project-plan`  | Project plan with scope, milestones, risks               |
| `data-analysis` | Data analysis with Python (`run_python`)                 |
| `meeting-notes` | Meeting summary with decisions and action items          |
| `docx`            | Word / OpenDocument documents with `create_file`       |
| `pdf`             | Polished PDFs (themes, figures, APA, LaTeX)            |
| `pptx`            | Presentations (layouts, speaker notes, deck PDF)       |
| `xlsx`            | Spreadsheets (typed columns, formulas, several sheets) |
| `canvas-design`   | Posters and visual pieces (SVG / PNG / PDF)            |
| `frontend-design` | Distinctive, self-contained HTML deliverables          |
| `theme-factory`   | Choosing and applying document / deck themes           |

### Third-party skills (attribution)

The last seven packs are ported from [anthropics/skills](https://github.com/anthropics/skills)
at commit `2c5958ecac7cee2b583967a2c4981d0f4a75c579`. Each upstream folder was
checked first: its `LICENSE.txt` is the Apache License 2.0. They were rewritten
for Roundtable's tools (`create_file`, `run_python` sandbox limits,
`web_search`) and translated to neutral Spanish, with English descriptions. They
keep attribution:

- front matter `source`, `license: Apache-2.0`, `license_file` and
  `upstream_copyright` (parsed into `BuiltinSkill.attribution`);
- an attribution header at the top of the body, stating the changes;
- the original license, unmodified, in `apps/api/skills/builtin/third-party/<name>/LICENSE.txt`;
- an entry in `THIRD_PARTY_NOTICES.md`.

`brand-guidelines` (Anthropic's own brand) was deliberately not ported. A test
(`catalog.test.ts`) checks that the seven packs load with attribution and their
license file.

To add one, drop a new `.md` file in that folder. Every pack must tell the model
to ask the user when required details are missing and never assume defaults.

## User skills

Settings > Skills lets each user create, edit and delete their own skills
(name `[a-z0-9-]`, 2-48 chars; description up to 200 chars; instructions up to
20,000 chars; up to 50 per user). They are stored in the `Skill` table, unique
per `(userId, name)`, and listed in the catalog only for their owner. A built-in
name always wins over a user skill with the same name.

API (all authenticated, every query filtered by the caller's `userId`):
`GET /skills`, `POST /skills`, `PATCH /skills/:id`, `DELETE /skills/:id`.

## How it reaches the model

- Prompt contributor (`apps/api/src/tools/skills.ts`): lists the catalog in the
  user's language (ES/EN) and tells the model to call `load_skill` before
  answering when a task clearly matches, and to ask the user when details are
  missing.
- `load_skill(name)` returns the instructions (or `{ error, available }`).
- Typing `/skill-name` at the start of a message forces that skill. The composer
  shows an autocomplete (`SkillAutocomplete`); the prompt tells the model to load
  the skill named in the leading slash command.
- Tool card (`LoadSkillCard`) shows which skill was loaded.

## Env vars

- `SKILLS_DIR` (optional): folder with the built-in skill files.

## Rollback

The migration `20261108060000_add_skills_deliverables` only adds tables. To roll
back, drop `Skill` and `Deliverable` and remove the code.
