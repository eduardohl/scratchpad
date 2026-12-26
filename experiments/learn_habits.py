"""Learn persona habits from recorded team runs, for free offline runs.

Every argument names a setting and the directories with its recordings, made
with --sharing-norm --deal-breakers --no-favorites on 2 days and 4 people:
    python -m experiments.learn_habits none/true=runs/a,runs/b both/true=runs/c
The setting is <none or both, for --warning-norm>/<true or mixed, for --false-warnings>.
"""

import csv
import json
import sys
from collections import defaultdict
from pathlib import Path
from statistics import mean

from sim.learned_brain import HABITS_FILE, LearnedBrain, Recorder, fit
from sim.profiles import PRESET_PROFILES
from sim.team import TEAM_POLICIES, TeamSim, team_metrics

POLICIES = {p.name: p for p in TEAM_POLICIES}


def play(policy: str, brain, seed: int, false_warnings: bool) -> TeamSim:
    sim = TeamSim(
        PRESET_PROFILES[:4], POLICIES[policy], brain, 2, seed,
        personal_favorites=False, deal_breakers=True, false_warnings=false_warnings,
    )
    brain.team, brain.decisions = sim.team, sim.decisions
    sim.run()
    return sim


def undecided(sims: list[TeamSim]) -> float:
    return mean(team_metrics(s.decisions)["team_decisions_none"] for s in sims)


def learn(directories: list[Path], false_warnings: bool) -> dict:
    counts, choices, recorded = defaultdict(lambda: [0, 0]), defaultdict(int), defaultdict(list)
    for directory in directories:
        with open(directory / "results.csv") as f:
            finished = sorted({(r["policy"], int(r["seed"])) for r in csv.DictReader(f)})
        for policy, seed in finished:
            events = [json.loads(line) for line in open(directory / f"{policy}-seed{seed}.jsonl")]
            recorded[policy].append(play(policy, Recorder(events, counts, choices), seed, false_warnings))
    habits = fit(counts, choices)

    # How alike teammates lean can't be read off single votes, so match how often teams end up undecided.
    def gap(taste: int) -> float:
        habits["shared_taste"] = taste
        return sum(
            abs(undecided([play(p, LearnedBrain(habits, s), s, false_warnings) for s in range(8000, 8060)]) - undecided(sims))
            for p, sims in recorded.items()
        )

    habits["shared_taste"] = min(range(6), key=gap)
    return habits


def main() -> None:
    settings = dict(argument.split("=", 1) for argument in sys.argv[1:])
    if not settings:
        raise SystemExit(__doc__)
    habits = json.loads(HABITS_FILE.read_text()) if HABITS_FILE.exists() else {}
    for setting, directories in settings.items():
        habits[setting] = learn([Path(d) for d in directories.split(",")], setting.endswith("/mixed"))
        print(f"learned {setting}", flush=True)
    HABITS_FILE.write_text(json.dumps(habits, indent=0, sort_keys=True) + "\n")


if __name__ == "__main__":
    main()
