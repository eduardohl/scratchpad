# scratchpad

## Behavioral simulation: communication policy vs. focus and results

A small agent-based simulation for studying how workplace communication
policies (sync-heavy meetings, async-default, mixed) affect focus time,
throughput, and stress, across agents with different psychological profiles.

Each agent is parameterized by a Big Five (OCEAN) personality profile and
works through a task backlog over simulated 30-minute blocks in an 8-hour
day. Meetings and async messages arrive according to an org-level
`CommunicationPolicy`; how quickly an agent checks messages, and how costly
an interruption is to recover from, is derived from their profile (see the
docstring in `sim/agent.py` for the exact, deliberately simple formulas).
This is a toy model for exploring policy tradeoffs, not a validated
psychological instrument.

Known limits when reading the benchmark:

- Outcomes follow from the assumed formulas and constants. The benchmark shows
  what those assumptions imply; it is not evidence about real workplaces.
- The benchmark agents are rule-based. See "Run the AI team" for Claude-driven ones.
- `openness` and `agreeableness` do not affect behavior yet.
- Policies differ in meetings, message volume, and response expectations all
  at once, so a gap between them can't be attributed to one of these alone.
- Meetings only have costs; benefits such as faster decisions aren't modeled.

### Run the benchmark

```
python3 -m experiments.run_benchmark --days 20 --seeds 8
```

This runs every preset persona (`sim/profiles.py`) against every preset
policy (`sim/communication.py`), prints a comparison table of mean outcomes
(focus blocks, interruptions, messages handled and unanswered, response
latency, tasks completed, end-of-run stress), and writes the raw per-scenario results to `benchmark_results.csv`.

### Run the AI team

```
pip install -r requirements.txt
export ANTHROPIC_API_KEY=...
python3 -m experiments.run_team --days 2 --seeds 3
```

Here Claude plays each persona. Teammates choose hour by hour what to work on,
when to open their inbox, what to write, and what to say in meetings. Two of
every three tasks need a number that a teammate learns at some point during the
run, so communication costs time but also unblocks work.

Twice a day the team also makes a joint decision within four hours. Points about
three options reach people at different times, what each person hears favors a
wrong option, and everyone has a personal favorite that isn't the best one. The
best option only shows when the points are pooled (a "hidden profile", a setup
from group decision research). `team_decisions_right` is the share they got
right, `team_hours_not_right` how many of the four hours passed without a
majority for the best option, `team_decisions_none` the share where no option
got a majority, and `team_private_points_shared` roughly how much of what only
one person knew was passed on. Add `--sharing-norm` to test a team that agrees to
share every point before voting, and `--warning-norm` for one that agrees to
believe teammates' warnings and recheck votes before the deadline
(`--warning-norm believe` or `--warning-norm recheck` for only one of the two).

Small models get almost none of these right. To make them easier, add
`--deal-breakers` (each wrong option breaks a company rule, which only one person
hears about), `--no-favorites`, or `--points-at-opening`. With `--deal-breakers`
the right answer no longer depends on how personas weigh the points. Add
`--false-warnings` to it to have someone wrongly hear, in half of the decisions,
that the best option breaks a rule, while someone else can correct that. Use
`--decisions-per-day 0` to leave these out.

This makes paid API calls: the command above is about 800 calls, roughly
$10 at the default model's list price in December 2026. A small model costs a
fraction of that (`--model`), which allows many more seeds. Use `--days 1 --seeds 1
--team-size 3` for a cheap try, and `--parallel 1` if you hit rate limits. Every
decision is saved in `runs/*.jsonl`, and per-person results in `runs/results.csv`.

#### Free runs, without an API key

```
python3 -m experiments.run_team --free --seeds 25 --sharing-norm --deal-breakers --no-favorites
```

`--free` makes no API calls. Personas follow habits learned from about 260
recorded small-model runs: how often they read, share, vote, and believe a
warning. `--warning-norm` and `--false-warnings` can be added. Checked on
recordings it was not fitted on (share of decisions right). The design was adjusted
a few times against the same check, so expect it to do somewhat worse elsewhere:

| | Real | Free |
|---|---|---|
| Effect of the warning norm, all warnings true | +32 to +49 points | +34 to +39 |
| Effect of the warning norm, some warnings false | +25 to +31 points | +19 to +22 |
| Async-Default minus Sync-Heavy, four settings | -12 to +17 points | -7 to -2 |

So use it to explore and to try out changes to the code, not to compare meeting
schedules. It finishes too few tasks and can't show how personas would react to a
rule that was never recorded. `experiments/learn_habits.py` learns from new recordings.

Limits when reading team results:

- Claude's idea of a personality is not a real person. Stress and focus are what
  the persona says, not a measurement.
- Time costs are still assumptions: 15 minutes each for reading, for writing, and
  for switching tasks, and one hour per meeting however little there is to say.
- In joint decisions, every point counts equally, so there is one right answer.
  Negotiation and creative work aren't modeled.
- The model matters as much as the policy. The default model's personas shared
  everything and got every joint decision right; a small model's personas mostly
  kept points to themselves and got nearly all of them wrong. Only compare
  policies within one model.
- Sharing is not the same as using. With `--deal-breakers`, small-model personas
  passed on almost every rule violation, but teammates often set it aside as
  unverified and voted for the rule-breaking option anyway. `--warning-norm`
  doubled the share of right decisions (36% to 78%, 25 seeds). With
  `--false-warnings` it still helped (14% to 45%), also in the decisions with a
  false warning (15% to 43%), but people finished about a quarter fewer tasks.
- Results vary between runs, so compare several seeds. With 30 seeds per policy,
  a gap of 13 points in decisions right was still within noise.

### Run the tests

```
python3 -m unittest discover -s tests -v
```

### Layout

- `sim/profiles.py` — Big Five persona presets
- `sim/tasks.py` — work backlog generation
- `sim/communication.py` — org communication policies (meeting/message scheduling)
- `sim/agent.py` — per-block agent decision rules (checking messages, context-switch cost, fatigue)
- `sim/engine.py` — runs one persona x policy scenario over N days
- `sim/metrics.py` — aggregates and prints scenario results
- `sim/llm_persona.py` — optional: ask Claude to write a first-person reflection from a persona, given a scenario's results (requires `ANTHROPIC_API_KEY`; not used by the core simulation)
- `sim/team.py` — AI team: tasks, messages, meetings, and time costs
- `sim/decisions.py` — joint decisions that need pooled information
- `sim/learned_brain.py` — free stand-in for Claude, using `sim/learned_habits.json`
- `experiments/learn_habits.py` — learns those habits from recorded runs
- `sim/claude_brain.py` — asks Claude for each persona's decisions
- `experiments/run_team.py` — CLI: run the AI team under each policy and compare
- `experiments/run_benchmark.py` — CLI: run every persona x policy combination and compare
