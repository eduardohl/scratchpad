# Working in this repo

## Standing rule from the owner (2026-12-24)

- Merge your own pull requests in this repo when the tests pass.
- No paid API runs without the owner's explicit OK for that run, with a cost
  estimate first (changed 2026-12-26; this replaces an earlier $20 allowance).
  Free, offline work can go ahead without asking.
- Only stop to ask if you hit a real problem.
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
- `experiments/run_team.py` makes paid calls, see the rule above. Keep to about 36 requests at once.
- Keep paid tests small: one policy, one question, 12 task sets per group with the
  small model (about $0.75). Going by earlier recordings, that finds an effect of 30
  points or more about 85% of the time. Try the free options first: `--free`, or
  analyzing recorded runs.
- Never commit or print API keys. They belong in environment variables.
- Choose difficulty settings in small trials on separate seeds, by scores pooled
  over the groups being compared. Fix the main question before the full run.
- The `Vercel` check on pull requests belongs to the Tablemate project and fails on
  branches without a `tablemate/` folder. It says nothing about this project.
