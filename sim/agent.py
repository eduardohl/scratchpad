"""Agent state and the per-block decision rules driven by a Profile.

The trait -> behavior formulas below are a deliberately simple, documented
model (not a validated psychological finding) so the effect of each policy
lever is legible and tunable:

- checking_interval: how many blocks an agent goes between checking async
  messages when left to their own preference. Higher conscientiousness ->
  more disciplined batching (longer interval). Higher neuroticism and
  extraversion -> more frequent, anxious/social checking (shorter interval).
- context_switch_penalty: focus blocks lost resuming deep work after an
  interruption (a meeting or a message check). Higher
  neuroticism -> costlier switches; higher conscientiousness -> cheaper
  recovery.
- effective_capacity: fraction of a block's nominal output an agent
  produces, degraded by stress (0-1). Interruptions add stress, scaled by
  neuroticism; half of it carries over to the next day.
"""

from dataclasses import dataclass, field

from sim.communication import CommunicationPolicy, schedule_meetings, schedule_messages
from sim.profiles import Profile
from sim.tasks import Task

MEETING_STRESS = 0.06
MESSAGE_CHECK_STRESS = 0.02
OVERNIGHT_STRESS_CARRYOVER = 0.5


def _clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def checking_interval_blocks(profile: Profile, enforce_immediate: bool) -> int:
    if enforce_immediate:
        return 1
    raw = 6 - profile.neuroticism * 4 - profile.extraversion * 1 + profile.conscientiousness * 3
    return int(round(_clamp(raw, 1, 8)))


def context_switch_penalty_blocks(profile: Profile) -> int:
    raw = 1 + profile.neuroticism * 2 - profile.conscientiousness * 1
    return int(round(_clamp(raw, 0, 3)))


@dataclass
class DayStats:
    focus_blocks: int = 0
    interruptions: int = 0
    messages_handled: int = 0
    response_latencies: list[int] = field(default_factory=list)
    tasks_completed: int = 0


class Agent:
    def __init__(self, profile: Profile, backlog: list[Task]):
        self.profile = profile
        self.backlog = backlog
        self.stress = 0.0
        self.pending_messages: list[int] = []  # arrival times, in blocks since day 0

    def effective_capacity(self) -> float:
        return 1 - 0.6 * self.stress

    def add_stress(self, amount: float) -> None:
        self.stress = min(1.0, self.stress + amount * (1 + self.profile.neuroticism))

    def current_task(self) -> Task | None:
        for task in self.backlog:
            if not task.done:
                return task
        return None

    def simulate_day(self, rng, policy: CommunicationPolicy, day: int, blocks_per_day: int) -> DayStats:
        meeting_starts = schedule_meetings(rng, policy, blocks_per_day)
        meeting_blocks = {s + i for s in meeting_starts for i in range(policy.meeting_length_blocks)}
        message_blocks = schedule_messages(rng, policy, blocks_per_day)

        interval = checking_interval_blocks(self.profile, policy.enforce_immediate_response)
        penalty = context_switch_penalty_blocks(self.profile)
        stats = DayStats()
        blocks_since_check = 0
        recovery_blocks = 0
        self.stress *= OVERNIGHT_STRESS_CARRYOVER

        for block in range(blocks_per_day):
            now = day * blocks_per_day + block
            self.pending_messages += [now] * message_blocks.count(block)

            if block in meeting_blocks:
                if block in meeting_starts:
                    stats.interruptions += 1
                    self.add_stress(MEETING_STRESS)
                recovery_blocks = penalty
                continue

            blocks_since_check += 1
            if blocks_since_check >= interval and self.pending_messages:
                blocks_since_check = 0
                stats.response_latencies += [now - arrival for arrival in self.pending_messages]
                stats.messages_handled += len(self.pending_messages)
                self.pending_messages = []
                stats.interruptions += 1
                self.add_stress(MESSAGE_CHECK_STRESS)
                recovery_blocks = penalty

            if recovery_blocks > 0:
                recovery_blocks -= 1
                continue

            task = self.current_task()
            if task is None:
                continue
            task.progress_blocks += self.effective_capacity()
            stats.focus_blocks += 1
            if task.done:
                stats.tasks_completed += 1

        return stats
