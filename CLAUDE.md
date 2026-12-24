# Working in this repo

## Standing rule from the owner (2026-12-24)

- Merge your own pull requests in this repo when the tests pass.
- Keep running the next experiments without asking, up to $20 of API credit in
  total. This is one total across all sessions, not per session. Add every round
  to the log below, and stop when the next round would go over.
- Only stop to ask if you hit the budget or a real problem.
- Still ask before deleting anything you didn't create, or changing anything
  outside this project, such as the Tablemate project or Vercel settings.

### Spending log

Estimated from token counts at list price.

| Date | Round | Cost |
|---|---|---|
| 2026-12-24 | False warnings, 12-team trial and 100-team run | about $3.50 |
| 2026-12-24 | Each half of the warning habit alone, 50 of 100 teams finished before the API credit ran out | about $1.50 |

## Project notes

- Tests: `python3 -m unittest discover -s tests` (offline, free).
- `experiments/run_team.py` makes paid calls. Keep to about 36 requests at once.
- Never commit or print API keys. They belong in environment variables.
- Choose difficulty settings in small trials on separate seeds, by scores pooled
  over the groups being compared. Fix the main question before the full run.
- The `Vercel` check on pull requests belongs to the Tablemate project and fails on
  branches without a `tablemate/` folder. It says nothing about this project.
