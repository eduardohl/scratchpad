"""Free, offline stand-in for Claude in the AI team, learned from recorded runs.

`Memory` works out from the text a member sees what they know. `Recorder` replays
a recorded run and counts what the persona did in each state. `fit` turns those
counts into rates, and `LearnedBrain` plays new teams from them. It can only
repeat habits that were recorded; it can't show how personas react to a new rule.
On recordings it had not seen, it got the effect of the warning norm about right
but not the difference between meeting schedules.
"""

import json
import math
import random
import re
from collections import defaultdict
from pathlib import Path

from sim.decisions import _OPTION_NAMES, Decision
from sim.team import NAMES, Member

_CLEARED = re.compile(r"passed|cleared|does(?: not|n't) break", re.I)
_SPEAKER = re.compile(rf"^({'|'.join(NAMES)})(?: said in the meeting)?: ")
_PRIOR_WEIGHT = 5
HABITS_FILE = Path(__file__).with_name("learned_habits.json")


def states(text: str, point: str) -> bool:
    """Whether free text passes on a point. Matched on keywords, so approximate."""
    option, claim = point.split(" ", 1)
    keywords = [w[:5] for w in re.findall("[a-z]{5,}", claim.lower())][:3]
    about_option = False
    for part in re.split(r"[.;\n!?]", text):
        if option in part:
            about_option = True
        elif re.search(r"\b[A-Z][a-z]+\b(?=:| )", part.strip()) and any(name in part for name in _other_options(option)):
            about_option = False
        if not about_option:
            continue
        if claim.startswith("passed the check"):
            if _CLEARED.search(part):
                return True
        elif claim.startswith("breaks our "):
            if claim.split()[2][:6] in part.lower() and not _CLEARED.search(part):
                return True
        elif sum(k in part.lower() for k in keywords) >= max(1, len(keywords) - 1):
            return True
    return False


def _other_options(option: str) -> list[str]:
    return [name for name in _OPTION_NAMES if name != option]


class Memory:
    """What one member knows, has passed on, and has heard teammates vote for."""

    def __init__(self, member: Member, decisions: list[Decision]):
        self.member = member
        self.decisions = decisions
        self.own: dict[str, set[str]] = {d.id: set() for d in decisions}
        self.heard: dict[str, set[str]] = {d.id: set() for d in decisions}
        self.passed_on: dict[str, set[str]] = {d.id: set() for d in decisions}
        self.others_votes: dict[str, dict[str, str]] = {d.id: {} for d in decisions}
        self.numbers: set[str] = set()  # every number the member has come across
        self.topics: dict[str, str] = {}  # number the member can pass on -> what it is
        self.requests = ""  # everything teammates have said, to look up what they asked for
        self.sent_numbers: set[str] = set()

    def take_in(self, situation: str) -> None:
        speaker, said = None, defaultdict(list)
        for line in situation.split("\n"):
            if own := re.match(r"You heard for (D\d+): (.*)\.$", line):
                self.own[own[1]].add(own[2])
            elif learned := re.match(r"You just learned: the (.*) is (\d+)\.$", line):
                self.numbers.add(learned[2])
                self.topics[learned[2]] = learned[1]
            elif re.match(r"D\d+ \(|[A-Z]+-\d+: |Day \d+, |Now decide|Unread messages", line):
                speaker = None
            elif match := _SPEAKER.match(line):
                speaker = match[1]
                said[speaker].append(line[match.end():])
            elif speaker:
                said[speaker].append(line)
        for name, lines in said.items():
            self._hear(name, "\n".join(lines))

    def _hear(self, name: str, text: str) -> None:
        self.numbers |= set(re.findall(r"\b\d{4}\b", text))
        self.requests += text + "\n"
        for d in self.open_decisions():
            self.heard[d.id] |= {p for p in all_points(d) if states(text, p)}
        for decision_id, option in announced_votes(text, self.open_decisions()):
            self.others_votes[decision_id][name] = option

    def open_decisions(self) -> list[Decision]:
        return [d for d in self.decisions if d.is_open]

    def unshared(self, d: Decision) -> list[str]:
        return sorted(self.own[d.id] - self.passed_on[d.id])

    def unsent_numbers(self) -> list[str]:
        return sorted(n for n in self.topics if n not in self.sent_numbers)

    def number_state(self, number: str, meeting: bool) -> tuple:
        return ("number", meeting, self.topics[number] in self.requests)

    def missing(self) -> list:
        """Started tasks that still need a number the member hasn't come across."""
        return [t for t in self.member.tasks if t.needs and t.quarters_done and not t.answered and t.value not in self.numbers]

    def warned(self, d: Decision, option: str) -> bool:
        x = self.features(d, option)
        return "warned firsthand" in x or "warned by other" in x

    def features(self, d: Decision, option: str) -> dict[str, int]:
        """What speaks for or against choosing an option, without the entries that are zero."""
        known = self.own[d.id] | self.heard[d.id]
        claims = [p.split(" ", 1)[1] for p in known if p.startswith(option + " ")]
        cleared = any(c.startswith("passed the check") for c in claims)
        warnings = [c for c in claims if c.startswith("breaks our ")]
        found = {c: 1 for c in claims if c not in warnings and not c.startswith("passed the check")}
        if cleared:
            found["cleared"] = 1
        elif warnings:
            firsthand = any(f"{option} {c}" in self.own[d.id] for c in warnings)
            found["warned firsthand" if firsthand else "warned by other"] = 1
        if d.votes.get(self.member.name) == option:
            found["current vote"] = 1
        if votes := sum(v == option for v in self.others_votes[d.id].values()):
            found["others' votes"] = votes
        return found

    # The states that rates are counted for.

    def voting_state(self, d: Decision, hour: int, meeting: bool) -> tuple:
        current = d.votes.get(self.member.name)
        doubt = self.warned(d, current) if current else sum(self.warned(d, o) for o in d.options)
        # People mostly wait for each other: once someone announces a vote, the others follow.
        others = min(2, len(self.others_votes[d.id]))
        return ("vote", meeting, current is not None, d.closes_at - hour, int(doubt), others)

    def message_state(self) -> tuple:
        has_points = any(self.unshared(d) for d in self.open_decisions())
        return ("message", self.member.name, bool(self.open_decisions()), has_points, bool(self.unsent_numbers()))


def all_points(d: Decision) -> set[str]:
    return {p for heard in d.points.values() for _, p in heard}


def point_kind(point: str) -> str:
    return "warning" if " breaks our " in point else "correction" if " passed the check" in point else "other"


def announced_votes(text: str, decisions: list[Decision]) -> list[tuple[str, str]]:
    found, current = [], None
    for part in re.split(r"[.;\n!?]", text):
        ids = re.findall(r"\bD\d+\b", part)
        current = ids[-1] if ids else current
        match = re.search(r"\bvot(?:e|ed|ing)\b", part)
        if not match:
            continue
        for d in decisions:
            if current in (None, d.id):
                options = [o for o in re.findall(r"\b[A-Z][a-z]+\b", part[match.start():]) if o in d.options]
                if options:
                    found.append((d.id, options[0]))
    return found


class _Player:
    """Keeps one Memory per member and tells the kinds of turns apart."""

    def __init__(self):
        self.team: list[Member] = []
        self.decisions: list[Decision] = []
        self.memories: dict[str, Memory] = {}
        self.hours: dict[str, int] = {}

    def _observe(self, member: Member, situation: str) -> tuple[Memory, int, bool, bool]:
        if member.name not in self.memories:
            self.memories[member.name] = Memory(member, self.decisions)
        memory = self.memories[member.name]
        memory.take_in(situation)
        if clock := re.search(r"^Day (\d+), (\d+):00\.", situation, re.M):
            self.hours[member.name] = (int(clock[1]) - 1) * 8 + int(clock[2]) - 9
        return memory, self.hours[member.name], "Team meeting, round" in situation, "Unread messages from:" in situation


class Recorder(_Player):
    """Replays a recorded run and counts what the personas did."""

    def __init__(self, events: list[dict], counts: dict, choices: dict):
        super().__init__()
        self.events = defaultdict(list)
        for event in events:
            self.events[event["member"]].append(event)
        self.counts = counts  # state -> [times it happened, times it could have]
        self.choices = choices  # (features per option, chosen index) -> count

    def _count(self, state: tuple, happened: bool) -> None:
        self.counts[state][0] += happened
        self.counts[state][1] += 1

    def decide(self, member: Member, situation: str) -> dict:
        event = self.events[member.name].pop(0)
        if event["situation"] != situation:
            raise ValueError("The recording doesn't match this simulation")
        decision = event["decision"]
        memory, hour, meeting, unread = self._observe(member, situation)
        if unread:
            self._count(("read", member.name, bool(memory.open_decisions())), decision["read_inbox"])
            if decision["read_inbox"]:
                return decision  # replaced by the next event

        if meeting:
            public = everything = decision["say"]
        else:
            public = "\n".join(m["text"] for m in decision["messages"] if m["to"] == "everyone")
            everything = "\n".join(m["text"] for m in decision["messages"])
            self._count(memory.message_state(), bool(decision["messages"]))
            tasks = {t.id: t for t in member.tasks}
            if member.last_task and not tasks[member.last_task].work_finished:
                stuck = tasks[member.last_task] in memory.missing()
                self._count(("stay", member.name, stuck), decision["task_id"] == member.last_task)
        speaking = bool(everything.strip())
        votes = {v["decision_id"]: v["option"] for v in decision["votes"]}
        for d in memory.open_decisions():
            voted = votes.get(d.id) in d.options
            self._count(memory.voting_state(d, hour, meeting), voted)
            if voted:
                key = (tuple(tuple(sorted(memory.features(d, o).items())) for o in d.options), d.options.index(votes[d.id]))
                self.choices[key] += 1
            if speaking:
                for point in memory.unshared(d):
                    shared = states(public, point)
                    self._count(("share", meeting, point_kind(point)), shared)
                    if shared:
                        memory.passed_on[d.id].add(point)
                if voted or d.votes.get(member.name):
                    self._count(("announce", meeting), any(i == d.id for i, _ in announced_votes(public, [d])))
        if speaking:
            for number in memory.unsent_numbers():
                self._count(memory.number_state(number, meeting), number in everything)
                if number in everything:
                    memory.sent_numbers.add(number)
            for task in memory.missing():
                self._count(("ask", meeting), task.needs in everything)
        for task in member.tasks:
            if task.needs and not task.answered and task.value in memory.numbers:
                self._count(("enter", meeting), any(a["task_id"] == task.id and task.value in a["number"] for a in decision["answers"]))
        return decision


def fit(counts: dict, choices: dict) -> dict:
    """Rates per state, pulled toward the average for that kind of state, and weights for choosing an option."""
    totals = defaultdict(lambda: [0, 0])
    for state, (happened, possible) in counts.items():
        totals[_family(state)][0] += happened
        totals[_family(state)][1] += possible
    averages = {family: happened / possible for family, (happened, possible) in totals.items()}
    rates = {
        json.dumps(state): (happened + _PRIOR_WEIGHT * averages[_family(state)]) / (possible + _PRIOR_WEIGHT)
        for state, (happened, possible) in counts.items()
    }
    return {
        "rates": rates,
        "averages": {json.dumps(family): rate for family, rate in averages.items()},
        "choice": _fit_choice(choices),
    }


def _family(state: tuple) -> tuple:
    return state[:3] if state[0] == "vote" else state[:2] if state[0] == "share" else state[:1]


def _probabilities(weights: dict[str, float], options: list[dict[str, int]]) -> list[float]:
    scores = [sum(weights.get(name, 0.0) * x for name, x in features.items()) for features in options]
    top = max(scores)
    exps = [math.exp(s - top) for s in scores]
    return [e / sum(exps) for e in exps]


def _fit_choice(choices: dict, ridge: float = 1.0, steps: int = 12) -> dict[str, float]:
    """Multinomial logit by Newton's method."""
    data = [([dict(o) for o in options], chosen, n) for (options, chosen), n in choices.items()]
    names = sorted({name for options, _, _ in data for o in options for name in o})
    index = {name: i for i, name in enumerate(names)}
    weights = dict.fromkeys(names, 0.0)
    for _ in range(steps):
        gradient = [-ridge * weights[name] for name in names]
        hessian = [[ridge * (i == j) for j in range(len(names))] for i in range(len(names))]
        for options, chosen, n in data:
            p = _probabilities(weights, options)
            mean: dict[int, float] = defaultdict(float)
            for pi, features in zip(p, options):
                for a, x in features.items():
                    mean[index[a]] += pi * x
                    for b, y in features.items():
                        hessian[index[a]][index[b]] += n * pi * x * y
            for a, x in options[chosen].items():
                gradient[index[a]] += n * x
            for i, x in mean.items():
                gradient[i] -= n * x
                for j, y in mean.items():
                    hessian[i][j] -= n * x * y
        step = _solve(hessian, gradient)
        weights = {name: weights[name] + change for name, change in zip(names, step)}
        if max(map(abs, step)) < 1e-6:
            break
    return weights


def _solve(a: list[list[float]], b: list[float]) -> list[float]:
    rows = [row[:] + [y] for row, y in zip(a, b)]
    n = len(rows)
    for i in range(n):
        pivot = max(range(i, n), key=lambda r: abs(rows[r][i]))
        rows[i], rows[pivot] = rows[pivot], rows[i]
        for r in range(n):
            if r != i:
                factor = rows[r][i] / rows[i][i]
                rows[r] = [x - factor * y for x, y in zip(rows[r], rows[i])]
    return [rows[i][n] / rows[i][i] for i in range(n)]


def _widen(spread: float) -> float:
    """Fitted logits average over shared leanings, so they are too small once the leanings are added back."""
    return math.sqrt(1 + 0.346 * spread**2)


class LearnedBrain(_Player):
    def __init__(self, habits: dict, seed: int):
        super().__init__()
        self.habits = habits
        self.seed = seed
        self.weights: dict[str, float] = {}
        self.dice: dict[str, random.Random] = {}

    def _prepare(self) -> None:
        """Teammates lean the same way on an option for reasons the points don't capture."""
        taste = self.habits.get("shared_taste", 0.0)
        dice = random.Random(f"{self.seed}-taste")
        tastes = {f"taste {d.id} {o}": dice.gauss(0, taste) for d in self.decisions for o in d.options}
        self.weights = {name: w * _widen(taste) for name, w in self.habits["choice"].items()} | tastes

    def _rate(self, state: tuple) -> float:
        rate = self.habits["rates"].get(json.dumps(state))
        return self.habits["averages"].get(json.dumps(_family(state)), 0.0) if rate is None else rate

    def _happens(self, member: Member, state: tuple) -> bool:
        return self.dice[member.name].random() < self._rate(state)

    def decide(self, member: Member, situation: str) -> dict:
        if not self.weights:
            self._prepare()
        dice = self.dice.setdefault(member.name, random.Random(f"{self.seed}-{member.name}"))
        memory, hour, meeting, unread = self._observe(member, situation)
        decision = {
            "reason": "", "read_inbox": False, "task_id": "none", "next_task_id": "none", "answers": [], "votes": [],
            "messages": [], "say": "", "stress": 0, "focus": 0,
        }
        if unread and self._happens(member, ("read", member.name, bool(memory.open_decisions()))):
            return decision | {"read_inbox": True}

        for task in member.tasks:
            if task.needs and not task.answered and task.value in memory.numbers and self._happens(member, ("enter", meeting)):
                decision["answers"].append({"task_id": task.id, "number": task.value})
        votes = {}
        for d in memory.open_decisions():
            if self._happens(member, memory.voting_state(d, hour, meeting)):
                p = _probabilities(self.weights, [memory.features(d, o) | {f"taste {d.id} {o}": 1} for o in d.options])
                votes[d.id] = dice.choices(d.options, p)[0]
        decision["votes"] = [{"decision_id": i, "option": o} for i, o in votes.items()]

        if meeting or self._happens(member, memory.message_state()):
            text = self._write(member, memory, votes, meeting)
            if meeting:
                decision["say"] = text
            else:
                decision["messages"] = [{"to": "everyone", "text": text or "Nothing new from me."}]
        if not meeting:
            decision["task_id"], decision["next_task_id"] = self._pick_tasks(member, memory)
        return decision

    def _write(self, member: Member, memory: Memory, votes: dict[str, str], meeting: bool) -> str:
        lines = []
        for d in memory.open_decisions():
            for point in memory.unshared(d):
                if self._happens(member, ("share", meeting, point_kind(point))):
                    memory.passed_on[d.id].add(point)
                    lines.append(f"{d.id}: {point}.")
            vote = votes.get(d.id) or d.votes.get(member.name)
            if vote and self._happens(member, ("announce", meeting)):
                lines.append(f"{d.id}: I'm voting {vote}.")
        for number in memory.unsent_numbers():
            if self._happens(member, memory.number_state(number, meeting)):
                memory.sent_numbers.add(number)
                lines.append(f"The {memory.topics[number]} is {number}.")
        for task in memory.missing():
            if self._happens(member, ("ask", meeting)):
                lines.append(f"{task.holder}, I still need the {task.needs}.")
        return "\n".join(lines)

    def _pick_tasks(self, member: Member, memory: Memory) -> tuple[str, str]:
        stuck = memory.missing()
        # Started tasks first, new ones next, and those waiting for a number last.
        unfinished = sorted((t for t in member.tasks if not t.work_finished), key=lambda t: 2 if t in stuck else not t.quarters_done)
        last = next((t for t in unfinished if t.id == member.last_task), None)
        if last:
            unfinished.remove(last)
            unfinished.insert(0 if self._happens(member, ("stay", member.name, last in stuck)) else 1, last)
        return tuple(([t.id for t in unfinished] + ["none", "none"])[:2])
