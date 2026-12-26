"""Compare communication policies with a team of Claude-played personas.

Makes paid API calls, except with --free. Usage:
    python -m experiments.run_team [--days 2] [--seeds 1] [--team-size 4]
"""

import argparse
import csv
import json
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import replace
from pathlib import Path
from statistics import mean

from sim.learned_brain import HABITS_FILE, LearnedBrain
from sim.profiles import PRESET_PROFILES
from sim.team import HOURS_PER_DAY, MEETING_ROUNDS, SHARING_NORM, TEAM_POLICIES, WARNING_NORMS, TeamPolicy, TeamSim, member_metrics, team_metrics


DEFAULT_MODEL = "claude-opus-5-6"
NOT_LEARNED = ("messages_sent", "wrong_answers", "stated_stress", "stated_focus")


def print_table(rows: list[dict], group_by: str) -> None:
    metrics = [k for k in rows[0] if k not in ("policy", "seed", "member", "profile")]
    groups = list(dict.fromkeys((r["policy"], r[group_by]) for r in rows))
    table = [["policy", group_by if group_by != "policy" else "", *metrics]]
    for policy, group in groups:
        subset = [r for r in rows if r["policy"] == policy and r[group_by] == group]
        table.append([policy, group if group_by != "policy" else "", *(f"{mean(r[m] for r in subset):.2f}" for m in metrics)])
    widths = [max(len(row[i]) for row in table) for i in range(len(table[0]))]
    for row in table:
        print("  ".join(cell.ljust(w) for cell, w in zip(row, widths)))


def run_one(policy: TeamPolicy, seed: int, args: argparse.Namespace) -> tuple[list[dict], Counter]:
    if args.free:
        brain = LearnedBrain(args.habits, seed)
    else:
        from sim.claude_brain import ClaudeBrain  # needs the anthropic package, which free runs don't
        brain = ClaudeBrain(policy, args.model, args.effort)
    with open(args.out / f"{policy.name}-seed{seed}.jsonl", "w") as transcript:
        sim = TeamSim(
            PRESET_PROFILES[: args.team_size], policy, brain, args.days, seed, args.decisions_per_day,
            personal_favorites=not args.no_favorites, points_at_opening=args.points_at_opening,
            deal_breakers=args.deal_breakers, false_warnings=args.false_warnings,
            log=lambda event: transcript.write(json.dumps(event) + "\n"),
        )
        brain.team, brain.decisions = sim.team, sim.decisions
        team = sim.run()
    if not args.free:
        print(f"finished {policy.name}, seed {seed}", flush=True)
    rows = [
        {"policy": policy.name, "seed": seed, "member": m.name, "profile": m.profile.name, **member_metrics(m), **team_metrics(sim.decisions)}
        for m in team
    ]
    if args.free:
        return [{k: v for k, v in row.items() if k not in NOT_LEARNED} for row in rows], Counter()
    return rows, brain.usage


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--days", type=int, default=2)
    parser.add_argument("--seeds", type=int, default=1, help="runs per policy, each with different tasks")
    parser.add_argument("--first-seed", type=int, default=0)
    parser.add_argument("--decisions-per-day", type=int, default=2, help="joint decisions the team has to make (0 for none)")
    parser.add_argument("--sharing-norm", action="store_true", help="teams agree to share every point before a joint decision")
    parser.add_argument("--warning-norm", nargs="?", const="both", choices=list(WARNING_NORMS), help="teams agree to believe warnings, recheck votes, or both (the default)")
    parser.add_argument("--no-favorites", action="store_true", help="easier decisions: nobody has a personal favorite")
    parser.add_argument("--points-at-opening", action="store_true", help="easier decisions: everyone hears their points at once")
    parser.add_argument("--deal-breakers", action="store_true", help="easier decisions: each wrong option breaks a rule that one person hears about")
    parser.add_argument("--false-warnings", action="store_true", help="with --deal-breakers: half of the decisions also have a wrong warning about the best option")
    parser.add_argument("--team-size", type=int, default=4, choices=range(2, len(PRESET_PROFILES) + 1))
    parser.add_argument("--policies", nargs="+", choices=[p.name for p in TEAM_POLICIES], default=[p.name for p in TEAM_POLICIES])
    parser.add_argument("--free", action="store_true", help="no API calls: play from habits learned from earlier runs with a small model")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--effort", default="low", choices=["low", "medium", "high", "xhigh", "max"])
    parser.add_argument("--parallel", type=int, default=3, help="runs at once; each makes up to one request per person")
    parser.add_argument("--out", type=Path, default=Path("runs"), help="directory for transcripts and the results CSV")
    args = parser.parse_args()
    if args.false_warnings and not args.deal_breakers:
        parser.error("--false-warnings needs --deal-breakers")

    if args.free:
        setting = f"{args.warning_norm or 'none'}/{'mixed' if args.false_warnings else 'true'}"
        habits = json.loads(HABITS_FILE.read_text())
        if not (args.sharing_norm and args.deal_breakers and args.no_favorites) or args.points_at_opening or setting not in habits:
            parser.error("--free needs --sharing-norm --deal-breakers --no-favorites, as in the recorded runs; "
                         "--false-warnings and --warning-norm (both) are optional")
        if args.team_size > 4:
            parser.error("--free knows the first 4 personas only")
        args.habits = habits[setting]

    policies = [p for p in TEAM_POLICIES if p.name in args.policies]
    if args.sharing_norm:
        policies = [replace(p, norm=p.norm + SHARING_NORM) for p in policies]
    if args.warning_norm:
        policies = [replace(p, norm=p.norm + WARNING_NORMS[args.warning_norm]) for p in policies]
    calls = sum(
        HOURS_PER_DAY + len(p.meeting_hours) * (MEETING_ROUNDS - 1) for p in policies
    ) * args.days * args.seeds * args.team_size
    if not args.free:
        print(f"At least {calls} API calls to {args.model}, plus one each time someone opens their inbox.\n", flush=True)

    args.out.mkdir(parents=True, exist_ok=True)
    jobs = [(policy, seed) for policy in policies for seed in range(args.first_seed, args.first_seed + args.seeds)]
    rows: list[dict] = []
    usage: Counter = Counter()
    with ThreadPoolExecutor(args.parallel) as pool:
        futures = {pool.submit(run_one, *job, args): job for job in jobs}
        for future in as_completed(futures):
            policy, seed = futures[future]
            try:
                job_rows, job_usage = future.result()
            except Exception as error:  # keep the finished runs, which were paid for
                print(f"FAILED {policy.name}, seed {seed}: {error}", flush=True)
                continue
            rows += job_rows
            usage += job_usage
    if not rows:
        raise SystemExit("Every run failed.")
    rows.sort(key=lambda r: ([p.name for p in TEAM_POLICIES].index(r["policy"]), r["seed"]))
    with open(args.out / "results.csv", "w", newline="") as f:
        writer = csv.DictWriter(f, rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)

    print("\nMean per person, by policy:\n")
    print_table(rows, "policy")
    print("\nBy persona:\n")
    print_table(rows, "profile")
    if not args.free:
        print(f"\nUsage: {dict(usage)}")
    print(f"Transcripts and results.csv are in {args.out}/")


if __name__ == "__main__":
    main()
