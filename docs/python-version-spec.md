# Spec: local Python version

> **Status: not built.** This is a plan for a version that runs on your computer and writes `results.csv` and `summary.md`. The working tool is the Google Sheets script in [`src/Code.gs`](../src/Code.gs).

## 1. Goal
Measure, for ONE real brand, how often AI answers mention it versus competitors across real buying questions, and which sites those answers cite.

## 2. Target
- Brand: `<BRAND>` (domain: `<DOMAIN>`)
- Category: `<CATEGORY>`   Location: `<COUNTRY/CITY>`
- Competitors: discovered automatically from the answers (see 5).

## 3. Inputs
- Prompts come from the **Queries tab of a Google Sheet** (columns: `Query`, `Stage` = awareness | comparison | purchase). Use a Google service account + `gspread`; sheet ID and credentials path in `.env`.
- 20 prompts: 7 awareness, 7 comparison, 6 purchase intent, written the way people really type or speak them. Seed them from Google autocomplete / People Also Ask.
- Secrets only in `.env` (never committed): `OPENAI_API_KEY` (or other provider), `SERPAPI_KEY` (optional), `GOOGLE_SHEET_ID`, `GOOGLE_APPLICATION_CREDENTIALS`.

## 4. Process
For each prompt, for each run:
1. Call the AI model with web search enabled.
2. Save the full answer text.
3. Extract every brand named (a cheap second model call returning JSON).
4. Record cited URLs / source domains if the API returns them.
5. Work out **order of first mention** (position of each brand in the answer).
6. Sleep 1–2 s between calls; retry 429/5xx twice with backoff; on failure log the error row and continue.

## 5. Outputs
`results.csv` — one row per prompt per run:
`date, run_number, stage, prompt, brands_mentioned, first_mention_order, client_mentioned (yes/no), client_position, cited_urls, cited_domains, error`

`summary.md`:
- Mention rate per brand (mentions ÷ answers), client highlighted
- Client presence and average position by stage
- Top 15 cited domains (mark client / competitor / publisher)
- 3 plain-English takeaways

## 6. Constraints
- Python 3.11+, `requirements.txt`, no secrets in code, `.gitignore` includes `.env` and `results.csv`.
- Provide `--dry-run` using fake answers (no API calls).
- Small functions: `ask()`, `extract_brands()`, `first_mention_order()`, `write_row()`, `summarise()`.
- Add `README.md` with setup, run command, and honest limitations (API ≠ consumer app, tiny sample, text matching misses variants).

## 7. Acceptance tests
- `python tracker.py --dry-run` creates `results.csv` and `summary.md` without keys.
- Three real runs append rows with increasing `run_number`.
- A bad API key produces an `error` row, not a crash.
- Git: work on branch `feature/visibility-tracker`, open a PR with a descriptive summary.
