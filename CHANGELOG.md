# Changelog

## 2026-12-21 21:26 IST

- **Who:** Claude Code, at the owner's request
- **What:** API keys are now hidden in every error message the script writes or shows
- **Why:** a failed SerpApi request could put the key in the Error column of a shared sheet
- **Evidence:** new tests make requests fail with a fake key and check that it never appears
- **Status:** published here; sheets with an older copy of the script need the new one pasted in
- **Undo:** revert this pull request

## 2026-12-21 21:24 IST

- **Who:** Claude Code, at the owner's request
- **What:** linked the Google Sheet from the README, and set the sheet to view-only for anyone with the link
- **Why:** let people see the tracker in use
- **Status:** published
- **Undo:** revert this pull request, and set the sheet's sharing back to Restricted

## 2026-12-21 20:27 IST

- **Who:** Claude Code, at the owner's request
- **What:** first release of this repo, with tracker v3, setup and metrics guides, sample questions and tests
- **Why:** give the tool a clear home that anyone can view, without run results or client data
- **Status:** published
- **Undo:** make the repository private in its GitHub settings
- **Note:** `src/Code.gs` is the v3 script from 2026-11-29, unchanged
