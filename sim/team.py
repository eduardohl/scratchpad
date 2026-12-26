"""A small team of AI-driven personas working on tasks that depend on each other.

Some tasks can only be finished with a fact that a teammate learns at some point
during the run, and people discover what a task needs only after starting it. So
communication costs time and also unblocks work. What each persona does with
an hour is decided by a `Brain` (see sim/claude_brain.py). The rules here only
cover time: an hour is four quarters, and reading messages, sending messages,
and picking up a different task (or resuming after a meeting) use one each.
"""

import random
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Callable, Protocol

from sim.decisions import OPEN_HOURS, Decision, build_decisions
from sim.profiles import Profile

HOURS_PER_DAY = 8
FIRST_HOUR = 9
QUARTERS_PER_HOUR = 4
TASK_EFFORT_QUARTERS = (8, 16)  # shortest and longest task
MEETING_ROUNDS = 2
NAMES = ["Alex", "Sam", "Robin", "Kim", "Jo"]

_COMPONENTS = ["billing", "search", "login", "reports", "mobile", "import", "audit", "email"]
_ATTRIBUTES = ["row limit", "timeout", "contract number", "port", "budget code", "ticket number", "record count", "batch size"]


@dataclass(frozen=True)
class TeamPolicy:
    name: str
    meeting_hours: tuple[int, ...]  # hours into the day
    push_messages: bool  # True: messages interrupt on arrival. False: they wait until opened.
    norm: str


TEAM_POLICIES = [
    TeamPolicy(
        "Sync-Heavy", (0, 4), True,
        "The whole team meets at 9:00 and at 13:00 every day. Chat messages pop up on your "
        "screen as they arrive, and teammates expect a reply within the hour.",
    ),
    TeamPolicy(
        "Async-Default", (), False,
        "There are no scheduled meetings. Messages wait in your inbox until you open it, "
        "and nobody expects an immediate reply.",
    ),
    TeamPolicy(
        "Mixed", (0,), False,
        "The whole team meets at 9:00 every day. Outside the meeting, messages wait in your "
        "inbox until you open it, and nobody expects an immediate reply.",
    ),
]


SHARING_NORM = (
    " The team has agreed that before a joint decision, everyone tells the others every point they have heard, "
    "also points against their own favorite."
)
_BELIEVE = " The team has agreed to treat a teammate's warning about an option as true unless someone disproves it"
WARNING_NORMS = {
    "both": f"{_BELIEVE}, and that everyone rechecks their vote before a joint decision closes.",
    "believe": f"{_BELIEVE}.",
    "recheck": " The team has agreed that everyone rechecks their vote before a joint decision closes.",
}


@dataclass
class TeamTask:
    id: str
    effort_quarters: int
    needs: str | None = None  # topic of the fact required to finish
    value: str | None = None
    holder: str | None = None
    quarters_done: int = 0
    answered: bool = False

    @property
    def work_finished(self) -> bool:
        return self.quarters_done >= self.effort_quarters

    @property
    def done(self) -> bool:
        return self.work_finished and (self.needs is None or self.answered)


@dataclass
class Message:
    sender: str
    text: str
    sent_at: int


@dataclass
class Member:
    name: str
    profile: Profile
    tasks: list[TeamTask]
    facts: list[tuple[int, str, str]] = field(default_factory=list)  # hour learned, topic, value
    inbox: list[Message] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)  # shown at the start of the next turn
    last_task: str | None = None
    productive_quarters: int = 0
    focused_hours: int = 0
    meeting_hours: int = 0
    messages_sent: int = 0
    read_delays: list[int] = field(default_factory=list)
    wrong_answers: int = 0
    stress: list[int] = field(default_factory=list)
    focus: list[int] = field(default_factory=list)


class Brain(Protocol):
    def decide(self, member: Member, situation: str) -> dict:
        """Return a decision matching `decision_schema` for this member."""


def decision_schema(member: Member, team: list[Member]) -> dict:
    teammates = [m.name for m in team if m is not member]
    rating = {"type": "integer", "enum": list(range(11))}
    properties = {
        "reason": {"type": "string", "description": "One sentence: what is on your mind."},
        "read_inbox": {"type": "boolean", "description": "Open your inbox now, before anything else."},
        "task_id": {"type": "string", "enum": [t.id for t in member.tasks] + ["none"]},
        "next_task_id": {
            "type": "string", "enum": [t.id for t in member.tasks] + ["none"],
            "description": "Task to move on to if the first one runs out of work before the hour is over.",
        },
        "answers": {
            "type": "array",
            "description": "Numbers to enter for your tasks. Takes no time. Enter each only once.",
            "items": {
                "type": "object",
                "properties": {
                    "task_id": {"type": "string", "enum": [t.id for t in member.tasks]},
                    "number": {"type": "string"},
                },
                "required": ["task_id", "number"],
                "additionalProperties": False,
            },
        },
        "votes": {
            "type": "array",
            "description": "Votes to cast or change in open joint decisions. Takes no time.",
            "items": {
                "type": "object",
                "properties": {"decision_id": {"type": "string"}, "option": {"type": "string"}},
                "required": ["decision_id", "option"],
                "additionalProperties": False,
            },
        },
        "messages": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "to": {"type": "string", "enum": teammates + ["everyone"]},
                    "text": {"type": "string"},
                },
                "required": ["to", "text"],
                "additionalProperties": False,
            },
        },
        "say": {"type": "string", "description": "What you say out loud. Only used in meetings; otherwise empty."},
        "stress": {**rating, "description": "How stressed you feel now, 0-10."},
        "focus": {**rating, "description": "How focused you feel now, 0-10."},
    }
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def _level(x: float) -> str:
    for limit, word in ((0.2, "very low"), (0.4, "low"), (0.6, "moderate"), (0.8, "high")):
        if x < limit:
            return word
    return "very high"


def persona_prompt(member: Member, team: list[Member], policy: TeamPolicy, decisions: list[Decision]) -> str:
    rule = " An option that breaks a company rule can't be used." if any(d.deal_breakers for d in decisions) else ""
    if any(d.false_warning for d in decisions):
        rule += " What people hear about broken rules is sometimes mistaken."
    p = member.profile
    traits = "\n".join(
        f"- {t}: {_level(getattr(p, t))}"
        for t in ("openness", "conscientiousness", "extraversion", "agreeableness", "neuroticism")
    )
    others = ", ".join(m.name for m in team if m is not member)
    tasks = ", ".join(t.id for t in member.tasks)
    joint = f"""

Now and then the team also has to choose between options together, within {OPEN_HOURS} hours. For the company, \
every advantage and disadvantage of an option matters about equally.{rule} Each of you votes, \
and can change the vote until it closes. An option needs votes from more than half of the team; otherwise \
nothing is decided.""" if decisions else ""
    return f"""\
You are {member.name}, {"a manager who also does hands-on work" if p.role == "manager" else "a team member"} \
in an office team with {others}. Play this person as they would really behave, weaknesses included, \
not as an ideal worker. Your personality:
{traits}

How the team communicates: {policy.norm}

Each turn is one working hour. You choose which task to work on, whether to open your inbox, and what \
messages to send. A task takes 2 to 4 hours of work. Opening messages, writing messages, and switching to a \
different task or resuming after a meeting each take about 15 minutes of the hour.

Your tasks, in no particular order: {tasks}. Some turn out to need a number that a teammate is responsible \
for; you find out which once you have started the task. You can keep working without the number, but the \
task is only finished once the work is done and you have entered the right number. In the same way, you will learn numbers \
over time that a teammate may need.{joint}"""


def build_team(profiles: list[Profile], days: int, rng: random.Random) -> list[Member]:
    # One more task than anyone could finish, so nobody runs out of work.
    per_member = days * HOURS_PER_DAY * QUARTERS_PER_HOUR // TASK_EFFORT_QUARTERS[0] + 1
    topics = [f"{c} {a}" for c in _COMPONENTS for a in _ATTRIBUTES]
    if len(profiles) * sum(i % 3 != 2 for i in range(per_member)) > len(topics):
        raise ValueError(f"Not enough distinct facts for {len(profiles)} people over {days} days")
    rng.shuffle(topics)

    team = [
        Member(name, profile, [
            TeamTask(f"{name.upper()}-{i + 1}", rng.randint(*TASK_EFFORT_QUARTERS)) for i in range(per_member)
        ])
        for name, profile in zip(NAMES, profiles)
    ]
    for member in team:
        for i, task in enumerate(member.tasks):
            if i % 3 != 2:  # two of every three tasks depend on a teammate
                holder = rng.choice([m for m in team if m is not member])
                task.needs, task.value, task.holder = topics.pop(), str(rng.randint(1000, 9999)), holder.name
                learned_at = rng.randrange(days * HOURS_PER_DAY * 3 // 4)
                holder.facts.append((learned_at, task.needs, task.value))
    return team


def _clock(hour: int) -> str:
    return f"Day {hour // HOURS_PER_DAY + 1}, {FIRST_HOUR + hour % HOURS_PER_DAY}:00"


def _closing_time(decision: Decision) -> str:
    return f"{FIRST_HOUR + (decision.closes_at - 1) % HOURS_PER_DAY + 1}:00"


def _task_status(task: TeamTask) -> str:
    if task.done:
        return f"{task.id}: finished"
    if task.quarters_done == 0:
        return f"{task.id}: not started"
    status = f"{task.id}: {task.quarters_done / QUARTERS_PER_HOUR:g} of {task.effort_quarters / QUARTERS_PER_HOUR:g} hours done"
    if task.needs is None:
        return status + ", needs nothing from others"
    return status + f", {'has' if task.answered else 'still needs'} the {task.needs} from {task.holder}"


class TeamSim:
    def __init__(
        self,
        profiles: list[Profile],
        policy: TeamPolicy,
        brain: Brain,
        days: int,
        seed: int,
        decisions_per_day: int = 2,
        personal_favorites: bool = True,
        points_at_opening: bool = False,
        deal_breakers: bool = False,
        false_warnings: bool = False,
        log: Callable[[dict], None] = lambda event: None,
    ):
        self.team = build_team(profiles, days, random.Random(seed))
        # Separate randomness, so the tasks stay the same with or without joint decisions.
        self.decisions = build_decisions(
            [m.name for m in self.team], days, HOURS_PER_DAY, decisions_per_day, random.Random(f"decisions-{seed}"),
            personal_favorites, points_at_opening, deal_breakers, false_warnings,
        )
        self.policy = policy
        self.brain = brain
        self.hours = days * HOURS_PER_DAY
        self.log = log

    def run(self) -> list[Member]:
        for hour in range(self.hours):
            self._update_decisions(hour)
            for member in self.team:
                member.notes += [f"You just learned: the {topic} is {value}." for h, topic, value in member.facts if h == hour]
            if hour % HOURS_PER_DAY in self.policy.meeting_hours:
                self._meeting(hour)
            else:
                self._work_hour(hour)
            for d in self._open_decisions():
                d.hours_not_right += d.chosen != d.best
        self._update_decisions(self.hours)
        return self.team

    def _record_told(self, member: Member, text: str) -> None:
        for d in self._open_decisions():
            d.told[member.name] = d.told.get(member.name, "") + " " + text

    def _open_decisions(self) -> list[Decision]:
        return [d for d in self.decisions if d.is_open]

    def _update_decisions(self, hour: int) -> None:
        for d in self.decisions:
            if hour == d.closes_at:
                d.is_open = False
                outcome = f"the team chose {d.chosen}" if d.chosen else "no option had enough votes, so nothing was decided"
                for member in self.team:
                    member.notes.append(f"{d.id} ({d.subject}) is closed: {outcome}.")
            elif hour == d.opens_at:
                d.is_open = True
                for member in self.team:
                    favorite = d.favorites.get(member.name)
                    member.notes.append(
                        f"The team has a joint decision to make ({d.id}): {d.subject}."
                        + (f" {favorite} would suit you personally best." if favorite else "")
                    )
            for member in self.team:
                member.notes += [f"You heard for {d.id}: {point}." for h, point in d.points[member.name] if h == hour]

    def _decision_status(self, member: Member) -> str:
        return "".join(
            f"\n{d.id} ({d.subject}): choose {', '.join(d.options[:-1])} or {d.options[-1]} before {_closing_time(d)}; "
            f"your vote: {d.votes.get(member.name, 'none yet')}"
            for d in self._open_decisions()
        )

    def _ask(self, member: Member, hour: int, situation: str) -> dict:
        text = "\n".join([*member.notes, situation])
        member.notes = []
        decision = self.brain.decide(member, text)
        self.log({"hour": hour, "member": member.name, "situation": text, "decision": decision})
        return decision

    def _open_inbox(self, member: Member, hour: int) -> str:
        lines = [f"{m.sender}: {m.text}" for m in member.inbox]
        member.read_delays += [hour - m.sent_at for m in member.inbox]
        member.inbox = []
        return "\n".join(lines)

    def _meeting(self, hour: int) -> None:
        for round_number in range(MEETING_ROUNDS):
            for member in self.team:
                decision = self._ask(
                    member, hour,
                    f"{_clock(hour)}. Team meeting, round {round_number + 1} of {MEETING_ROUNDS}."
                    f"{self._decision_status(member)}\nIt is your turn to speak; use `say`. "
                    "In the same turn you can also vote and enter numbers.",
                )
                self._enter(member, decision)
                self._record_told(member, decision["say"])
                for other in self.team:
                    if other is not member and decision["say"].strip():
                        other.notes.append(f"{member.name} said in the meeting: {decision['say']}")
                if round_number == MEETING_ROUNDS - 1:
                    self._record_mood(member, decision)
        for member in self.team:
            member.meeting_hours += 1
            member.last_task = None

    def _work_hour(self, hour: int) -> None:
        with ThreadPoolExecutor(len(self.team)) as pool:
            choices = list(pool.map(lambda m: self._choose(m, hour), self.team))
        for member, (decision, read) in zip(self.team, choices):
            self._apply(member, decision, read, hour)

    def _choose(self, member: Member, hour: int) -> tuple[dict, bool]:
        situation = f"{_clock(hour)}.\n" + "\n".join(_task_status(t) for t in member.tasks)
        situation += self._decision_status(member)
        if not member.inbox:
            return self._ask(member, hour, situation + "\nNo new messages. Decide your hour."), False
        if self.policy.push_messages:
            messages = self._open_inbox(member, hour)
            return self._ask(member, hour, f"{situation}\nMessages popped up:\n{messages}\nDecide your hour."), True

        senders = ", ".join(m.sender for m in member.inbox)
        decision = self._ask(member, hour, f"{situation}\nUnread messages from: {senders}. Decide your hour.")
        if not decision["read_inbox"]:
            return decision, False
        messages = self._open_inbox(member, hour)
        return self._ask(
            member, hour,
            f"You opened your inbox:\n{messages}\nNow decide the same hour again; this replaces your last decision.",
        ), True

    def _apply(self, member: Member, decision: dict, read: bool, hour: int) -> None:
        self._record_mood(member, decision)
        self._enter(member, decision)
        quarters = QUARTERS_PER_HOUR - read
        if decision["messages"]:
            quarters -= 1
            self._record_told(member, " ".join(m["text"] for m in decision["messages"]))
            for message in decision["messages"]:
                member.messages_sent += 1
                for other in self.team:
                    if other is not member and message["to"] in (other.name, "everyone"):
                        other.inbox.append(Message(member.name, message["text"], hour))

        tasks = {t.id: t for t in member.tasks}
        productive = 0
        for task_id in (decision["task_id"], decision["next_task_id"]):
            task = tasks.get(task_id)
            if task is None or quarters <= 0:
                continue
            if task.work_finished:
                member.notes.append(f"There was no work left to do on {task.id}.")
                continue
            if task.id != member.last_task:
                quarters -= 1
            member.last_task = task.id
            added = min(quarters, task.effort_quarters - task.quarters_done)
            task.quarters_done += added
            quarters -= added
            productive += added
        member.productive_quarters += productive
        member.focused_hours += productive == QUARTERS_PER_HOUR

    def _enter(self, member: Member, decision: dict) -> None:
        """Record numbers and votes, which take no time and also work during meetings."""
        tasks = {t.id: t for t in member.tasks}
        for entry in decision["answers"]:
            task = tasks[entry["task_id"]]
            if not task.needs or task.answered:
                continue
            number = re.sub(r"\D", "", entry["number"])
            if number == task.value:
                task.answered = True
            else:
                member.wrong_answers += 1
                member.notes.append(f"{number or 'An empty number'} was rejected as the {task.needs} for {task.id}.")

        open_decisions = {d.id: d for d in self._open_decisions()}
        for vote in decision["votes"]:
            joint = open_decisions.get(vote["decision_id"])
            if joint is None:
                member.notes.append(f"Your vote was not counted: {vote['decision_id']} is not open.")
            elif vote["option"] not in joint.options:
                member.notes.append(f"Your vote was not counted: {vote['option']} is not an option for {joint.id}.")
            else:
                joint.votes[member.name] = vote["option"]

    @staticmethod
    def _record_mood(member: Member, decision: dict) -> None:
        member.stress.append(decision["stress"])
        member.focus.append(decision["focus"])


def team_metrics(decisions: list[Decision]) -> dict[str, float]:
    if not decisions:
        return {}
    metrics = {
        "team_decisions_right": sum(d.chosen == d.best for d in decisions) / len(decisions),
        "team_private_points_shared": sum(d.private_points_shared for d in decisions) / len(decisions),
        "team_hours_not_right": sum(d.hours_not_right for d in decisions) / len(decisions),
        "team_decisions_none": sum(d.chosen is None for d in decisions) / len(decisions),
    }
    misled = [d.chosen == d.best for d in decisions if d.false_warning]
    others = [d.chosen == d.best for d in decisions if not d.false_warning]
    if misled and others:
        metrics["team_right_with_false_warning"] = sum(misled) / len(misled)
        metrics["team_right_without_false_warning"] = sum(others) / len(others)
    return metrics


def member_metrics(member: Member) -> dict[str, float]:
    def avg(xs):
        return sum(xs) / len(xs) if xs else 0.0

    return {
        "tasks_done": sum(t.done for t in member.tasks),
        "productive_hours": member.productive_quarters / QUARTERS_PER_HOUR,
        "focused_hours": member.focused_hours,
        "tasks_waiting": sum(t.work_finished and not t.done for t in member.tasks),
        "meeting_hours": member.meeting_hours,
        "messages_sent": member.messages_sent,
        "avg_read_delay_hours": avg(member.read_delays),
        "wrong_answers": member.wrong_answers,
        "stated_stress": avg(member.stress),
        "stated_focus": avg(member.focus),
    }
