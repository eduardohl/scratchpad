"""Joint decisions that a team only gets right by pooling what its members know.

Each one is a "hidden profile", a setup from group decision research: points
everybody hears favor a decoy, while the points that make another option the
best are spread out, one per person. Every point counts equally, so the best
option is the one with the most advantages minus disadvantages.
"""

import random
from dataclasses import dataclass, field

MIN_TEAM_SIZE = 3  # with two people the hidden points cannot outweigh the shared ones
OPEN_HOURS = 5
LATEST_OPENING = 3  # hours into the day, so every decision closes the same day

_SUBJECTS = [
    "backup supplier", "support tool", "training course", "office layout", "phone contract", "survey company",
    "translation agency", "booking system", "event venue", "print shop", "cleaning company", "travel agency",
]
_OPTION_NAMES = ["Alder", "Birch", "Cedar", "Hazel", "Maple", "Rowan", "Willow", "Aspen", "Linden"]
_ADVANTAGES = [
    "costs less than we budgeted", "can start next week", "has a contact person who answers quickly",
    "is easy to cancel", "was praised by another department", "comes with free training", "needs no approval from legal",
    "works with what we already have", "has a long warranty", "has room to grow with us", "is simple to learn",
]
_DISADVANTAGES = [
    "has hidden setup fees", "had two outages last year", "locks us in for three years", "is slow to fix mistakes",
    "needs extra paperwork every month", "got poor reviews from a partner", "is only reachable in the mornings",
    "lost its most experienced people", "has raised its prices twice",
]


@dataclass
class Decision:
    id: str
    subject: str
    options: list[str]
    best: str
    opens_at: int
    points: dict[str, list[str]]  # what each member hears when it opens
    votes: dict[str, str] = field(default_factory=dict)
    is_open: bool = False

    @property
    def closes_at(self) -> int:
        return self.opens_at + OPEN_HOURS

    @property
    def chosen(self) -> str | None:
        """The option more than half of the team voted for, if any."""
        for option in self.options:
            if sum(v == option for v in self.votes.values()) * 2 > len(self.points):
                return option
        return None


def build_decisions(names: list[str], days: int, hours_per_day: int, per_day: int, rng: random.Random) -> list[Decision]:
    if per_day and len(names) < MIN_TEAM_SIZE:
        raise ValueError(f"Joint decisions need a team of at least {MIN_TEAM_SIZE}")
    if days * per_day > len(_SUBJECTS):
        raise ValueError(f"At most {len(_SUBJECTS)} joint decisions per run")
    subjects = rng.sample(_SUBJECTS, days * per_day)
    openings = sorted(day * hours_per_day + rng.randint(0, LATEST_OPENING) for day in range(days) for _ in range(per_day))

    decisions = []
    for i, (subject, opens_at) in enumerate(zip(subjects, openings)):
        options = rng.sample(_OPTION_NAMES, 3)
        best, decoy, other = rng.sample(options, 3)
        good = iter(rng.sample(_ADVANTAGES, len(names) + 3))
        bad = iter(rng.sample(_DISADVANTAGES, len(names) + 1))
        shared = [
            f"{decoy} {next(good)}", f"{decoy} {next(good)}", f"{best} {next(bad)}",
            f"{other} {next(good)}", f"{other} {next(bad)}",
        ]
        points = {name: shared + [f"{best} {next(good)}"] for name in names}
        for name in rng.sample(names, len(names) - 1):
            points[name].append(f"{decoy} {next(bad)}")
        for heard in points.values():
            rng.shuffle(heard)
        decisions.append(Decision(f"D{i + 1}", subject, options, best, opens_at, points))
    return decisions
