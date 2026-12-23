"""Claude plays each team member, with a separate running conversation per person."""

import json
from collections import Counter

import anthropic

from sim.decisions import Decision
from sim.team import Member, TeamPolicy, decision_schema, persona_prompt

DEFAULT_MODEL = "claude-opus-5-6"
MAX_ATTEMPTS = 3


class ClaudeBrain:
    def __init__(self, policy: TeamPolicy, model: str = DEFAULT_MODEL, effort: str = "low"):
        self.client = anthropic.Anthropic(max_retries=8)
        self.policy = policy
        self.model = model
        self.effort = effort
        self.team: list[Member] = []
        self.decisions: list[Decision] = []
        self.histories: dict[str, list[dict]] = {}
        self.usage: Counter = Counter()

    def decide(self, member: Member, situation: str) -> dict:
        history = self.histories.setdefault(member.name, [])
        history.append({"role": "user", "content": situation})
        for _ in range(MAX_ATTEMPTS):
            response = self.client.messages.create(
                model=self.model,
                max_tokens=8000,
                cache_control={"type": "ephemeral"},
                system=persona_prompt(member, self.team, self.policy, self.decisions),
                messages=history,
                output_config={
                    "effort": self.effort,
                    "format": {"type": "json_schema", "schema": decision_schema(member, self.team)},
                },
            )
            for key in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"):
                self.usage[key] += getattr(response.usage, key) or 0
            self.usage["calls"] += 1
            if response.stop_reason == "end_turn":
                text = next(b.text for b in reversed(response.content) if b.type == "text")
                history.append({"role": "assistant", "content": text})
                return json.loads(text)
        raise RuntimeError(f"No usable decision for {member.name}: {response.stop_reason}")
