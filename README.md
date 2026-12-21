# AI Visibility Tracker

See how often AI answers name your brand, which competitors they name instead, and which websites they cite. It runs inside a Google Sheet, with no server to set up.

**Engines:** Google AI Overview (through SerpApi), ChatGPT, Gemini, Perplexity and Claude.

## See it in a real sheet

**[Open the Google Sheet (view only)](https://docs.google.com/spreadsheets/d/1RNZT2_fAbqG2TXTY540sBiv4hWN02Er_5sUuY4pxgKo/edit?usp=sharing)**

It shows a small test from 29 November 2026: 7 questions on Google AI Overview, using Profound as the example brand. Profound isn't a client of mine.

The test used an earlier version (v2), which counted a competitor twice if it was listed twice. That's why Semrush shows 143%; the correct figure is 71%. The version in this repo (v3) counts each brand once per answer.

## What it does

For each question, on each engine you turn on, the tracker:

1. asks the engine and saves the full answer
2. checks whether your brand is **mentioned** (named in the answer) or **cited** (your site is linked as a source)
3. finds the competitors in the answer by itself
4. saves every cited page, and what the answer used it for
5. updates the trend, gap and summary tabs

## Quick start

1. Create a Google Sheet and open **Extensions → Apps Script**.
2. Replace everything in the editor with [`src/Code.gs`](src/Code.gs) and save.
3. Reload the sheet. An **AI Visibility** menu appears.
4. Run **1. Set up sheets**, then fill in the **Config** and **Queries** tabs.
5. Leave `Dry run` as `TRUE` and choose **Run tracker now**. This uses fake data and costs nothing.
6. For real answers, add your keys with **2. Set an API key** and set `Dry run` to `FALSE`.

The full walkthrough is in [docs/setup.md](docs/setup.md).

## What's in this repo

| Path | What it is |
|---|---|
| [`src/Code.gs`](src/Code.gs) | The tracker (Google Apps Script) |
| [`docs/setup.md`](docs/setup.md) | Install, settings, API keys, schedules and cost |
| [`docs/tabs-and-metrics.md`](docs/tabs-and-metrics.md) | What each tab holds and how each number is worked out |
| [`docs/python-version-spec.md`](docs/python-version-spec.md) | Plan for a local Python version (not built) |
| [`examples/queries.csv`](examples/queries.csv) | 20 sample questions to copy |
| [`tests/`](tests/) | Checks for the script's logic |
| [`CHANGELOG.md`](CHANGELOG.md) | What changed and when |

This repo has the tool only. Test results stay in the Google Sheet, and `.gitignore` blocks common export files.

## Limits

- **Small samples move a lot.** AI answers vary from one run to the next. Compare several runs before drawing a conclusion.
- **API answers can differ from the apps.** What a person sees in ChatGPT or Gemini may not match.
- **Competitor detection isn't perfect.** An AI model reads each answer and lists the brands, so it can miss or invent one.
- **Brand names that are ordinary words** can be counted when the answer didn't mean the brand.

## Keep your keys safe

Keys are stored in the sheet's Script Properties, not in the code. Anyone who can edit the sheet can open the script and read them, so give other people view access only. The script hides keys in the error messages it writes. Versions before 21 December 2026 didn't, so if you use an older copy, replace the script and check the **Error** column before you share the sheet.

## Run the tests

You need Node.js 18 or newer. There is nothing to install.

```bash
node --test tests/*.test.js
```
