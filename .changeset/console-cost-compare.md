---
"@qajitsu/cli": minor
---

Console: the Cost page filters by label, component and release next to the model, and compares the same spending over
the last weeks, months or releases. Labels and components come from each run's ticket snapshot; `qj release` now
records the release's tickets (`exports/releases/<name>.tickets.json`). CSV and XLSX exports carry the filters and the
comparison.
