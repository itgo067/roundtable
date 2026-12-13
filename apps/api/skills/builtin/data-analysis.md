---
name: data-analysis
title_es: Análisis de datos con Python
title_en: Data analysis with Python
description_es: Analiza datos ejecutando Python real (estadística, agregaciones, tendencias) y explica los resultados.
description_en: Analyzes data by running real Python (statistics, aggregations, trends) and explains the results.
---

# Data analysis with Python

**Missing details:** if a detail you need is missing or ambiguous (audience, format, scope, file name, data source, deadline...), ASK the user before proceeding. Never assume a default for something the user did not specify. Ask short, specific questions, and only about what you cannot do without.

Goal: answer questions about the user's data with computed results, never guesses.

## Process

1. **Understand the data.** Identify the source (pasted table, CSV text, attached file
   content, numbers in the conversation), its columns, types and units. State the question
   being answered.
2. **Compute with `run_python`.** The sandbox has the Python 3 standard library only
   (`csv`, `json`, `statistics`, `math`, `datetime`, `collections`, `itertools`,
   `decimal`, `io`) - no pandas, numpy or network. Embed the data in the script (e.g. a
   CSV string read with `csv.DictReader(io.StringIO(...))`).
3. **Validate.** Print row counts, missing values and a few sample rows before the
   analysis. Handle dirty data explicitly (thousands separators, empty cells, dates).
4. **Analyze.** Descriptive statistics, group-bys, rates, growth, rankings, outliers -
   whatever the question needs. Print clearly labeled results.
5. **Explain.** Summarize the findings in plain language: the answer first, then the
   supporting numbers, then caveats (sample size, missing data, correlation is not
   causation).

## Rules

- Never present a number you did not compute or read from the data.
- If `run_python` is not available, say so and show the method; compute only trivial
  arithmetic by hand and flag it as unverified.
- Keep scripts small; split big analyses into several runs.
- When the user wants the result as a file, pass the computed table to `create_file`
  (CSV or JSON for data, Markdown/DOCX/PDF for a report).
- Offer a simple text chart (e.g. a bar of `#` characters) only when it helps.
