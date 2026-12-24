"""Joint decisions that a team only gets right by pooling what its members know.

Each one is a "hidden profile", a setup from group decision research: points
everybody hears favor a decoy, while the points that make another option the
best are spread out over people and arrive over time. Everyone also has a personal
favorite that is not the best option. Every point counts equally, so the best
option is the one with the most advantages minus disadvantages.

With `deal_breakers`, each wrong option also breaks a company rule and only one
person hears about it. The right answer then doesn't depend on how people weigh
the points, only on whether those two speak up and the others listen.

With `false_warnings`, half of the decisions also have someone hear that the best
option breaks a rule, which is wrong, and someone else hear that it passed the check.
"""

import random
import re
from dataclasses import dataclass, field

MIN_TEAM_SIZE = 3  # with two people the hidden points cannot outweigh the shared ones
OPEN_HOURS = 4
LATEST_PRIVATE_POINT = 2  # hours after opening
LATEST_OPENING = 4  # hours into the day, so every decision closes the same day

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
_DEAL_BREAKERS = [
    "breaks our security rules", "breaks our privacy rules", "breaks our safety rules", "breaks our accessibility rules",
]


@dataclass
class Decision:
    id: str
    subject: str
    options: list[str]
    best: str
    opens_at: int
    points: dict[str, list[tuple[int, str]]]  # member -> (hour heard, point)
    favorites: dict[str, str]  # member -> option that suits them personally; empty if nobody has one
    deal_breakers: bool = False
    false_warning: bool = False  # someone wrongly hears that the best option breaks a rule
    votes: dict[str, str] = field(default_factory=dict)
    told: dict[str, str] = field(default_factory=dict)  # member -> everything they told others while open
    is_open: bool = False
    hours_not_right: int = 0  # hours that ended without a majority for the best option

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

    @property
    def private_points_shared(self) -> float:
        """Share of the points only one person heard that they passed on. Matched on keywords, so approximate."""
        heard = {name: {point for _, point in points} for name, points in self.points.items()}
        everyone = set.intersection(*heard.values())
        private = [(name, point) for name in heard for point in heard[name] - everyone]
        return sum(_mentions(self.told.get(name, ""), point) for name, point in private) / len(private)


def _mentions(text: str, point: str) -> bool:
    option, claim = point.split(" ", 1)
    keywords = [w[:5] for w in re.findall("[a-z]{5,}", claim.lower())][:3]
    found = sum(k in text.lower() for k in keywords)
    return option in text and found >= max(1, len(keywords) - 1)


def build_decisions(
    names: list[str],
    days: int,
    hours_per_day: int,
    per_day: int,
    rng: random.Random,
    personal_favorites: bool = True,
    points_at_opening: bool = False,
    deal_breakers: bool = False,
    false_warnings: bool = False,
) -> list[Decision]:
    """For the same `rng` seed, the flags change nothing about the decisions except what they name."""
    if false_warnings and not deal_breakers:
        raise ValueError("False warnings need deal breakers")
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
        private = {name: [f"{best} {next(good)}"] for name in names}
        for name in rng.sample(names, len(names) - 1):
            private[name].append(f"{decoy} {next(bad)}")
        points = {
            name: [(opens_at, point) for point in rng.sample(shared, len(shared))]
            + [(opens_at + rng.randint(0, LATEST_PRIVATE_POINT), point) for point in private[name]]
            for name in names
        }
        favorites = {name: rng.choice([decoy, other]) for name in names}
        if not personal_favorites:
            favorites = {}
        decisions.append(Decision(f"D{i + 1}", subject, options, best, opens_at, points, favorites))
    if deal_breakers:
        for d in decisions:
            d.deal_breakers = True
            wrong = [option for option in d.options if option != d.best]
            for name, option, rule in zip(rng.sample(names, 2), wrong, rng.sample(_DEAL_BREAKERS, 2)):
                d.points[name].append((d.opens_at + rng.randint(0, LATEST_PRIVATE_POINT), f"{option} {rule}"))
    if false_warnings:
        for d in rng.sample(decisions, (len(decisions) + 1) // 2):
            d.false_warning = True
            used = {point.split(" ", 1)[1] for heard in d.points.values() for _, point in heard}
            rule = rng.choice([r for r in _DEAL_BREAKERS if r not in used])
            correction = f"passed the check, so it does not {rule.replace('breaks', 'break')}"
            for name, claim in zip(rng.sample(names, 2), (rule, correction)):
                d.points[name].append((d.opens_at + rng.randint(0, LATEST_PRIVATE_POINT), f"{d.best} {claim}"))
    if points_at_opening:
        for d in decisions:
            d.points = {name: [(d.opens_at, point) for _, point in heard] for name, heard in d.points.items()}
    return decisions
