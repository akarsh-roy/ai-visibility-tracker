# Setup

## 1. Add the script

1. Create a Google Sheet, then open **Extensions → Apps Script**.
2. Delete the sample code, paste in [`src/Code.gs`](../src/Code.gs) and save. Keep `/** @OnlyCurrentDoc */` as the first line.
3. Reload the sheet and choose **AI Visibility → 1. Set up sheets**. Google asks for permission the first time.

## 2. Fill in the Config tab

| Setting | What to enter |
|---|---|
| Client name | The brand, as people write it |
| Client aliases | Other spellings, separated by commas |
| Client domains | The brand's websites, separated by commas |
| Country code, Language code | For example `us` and `en` |
| Repeats per query | How many times to ask each chatbot (1 to 5). Google AI Overview is always asked once |
| Category / niche, Buyer location | Used when the tool writes questions for you |
| Dry run | `TRUE` for free fake data, `FALSE` for real answers |
| Brand extractor | The AI that lists the brands in each answer: `ChatGPT`, `Gemini`, `Claude` or `None` |
| Use … | `TRUE` for each engine you want to ask |
| Model - … | The model name. These change, so check the provider's docs |

If the brand extractor is `None`, or its key is missing, competitors come from the cited websites and the Competitors tab. That is less accurate but adds no cost.

## 3. Add questions

Put one question per row on the **Queries** tab, with its stage in column B: `awareness`, `comparison` or `purchase`. Leave the client's name out of the questions. Rows that start with `#` are skipped.

You can:

- write your own
- copy [`examples/queries.csv`](../examples/queries.csv) and change it to suit your category
- choose **3. Generate 20 queries (7/7/6)**, then read and edit the result. This needs the brand extractor's key and `Dry run` set to `FALSE`

The **Competitors** tab is optional. Use it only to join different spellings of a name or to add a known website.

## 4. Test, then run

1. With `Dry run` set to `TRUE`, choose **Run tracker now** and check that the tabs fill in.
2. Add a key for each engine with **2. Set an API key**.
3. Set `Dry run` to `FALSE` and run it again.

| Engine | Key name |
|---|---|
| Google AI Overview | `SERPAPI_KEY` |
| ChatGPT | `OPENAI_API_KEY` |
| Gemini | `GEMINI_API_KEY` |
| Perplexity | `PERPLEXITY_API_KEY` |
| Claude | `ANTHROPIC_API_KEY` |

Long runs pause and continue by themselves, because Google limits how long a script can run.

## 5. Run on a schedule

Use the menu to run daily or weekly on Mondays, at about 8 AM. **Stop scheduled runs** turns it off. Every run adds a new tab and uses your paid keys.

## Cost

You pay the engine providers directly. Each answer costs one engine request plus one small request to the brand extractor.

For example, 50 questions × 3 chatbots × 2 repeats is 300 answers, so about 600 requests. The script asks you to confirm before a run you start by hand goes over 150 answers. Scheduled runs don't ask.

## Upgrading from an older version

Older versions used different columns. Make a copy of the sheet first. Then delete the old `Run …`, **History** and **Brand history** tabs, paste in the new script and run **1. Set up sheets**. Your Config values stay.
