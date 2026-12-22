import random
import unittest

from sim.profiles import PRESET_PROFILES
from sim.team import HOURS_PER_DAY, TEAM_POLICIES, TeamSim, build_team, decision_schema, member_metrics, persona_prompt

SYNC, ASYNC, MIXED = TEAM_POLICIES
IDLE = dict(reason="", read_inbox=False, task_id="none", next_task_id="none", answers=[], messages=[], say="", stress=5, focus=5)


class ScriptedBrain:
    """Calls `script(member, situation)` and fills in idle defaults."""

    def __init__(self, script):
        self.script = script

    def decide(self, member, situation):
        return {**IDLE, **self.script(member, situation)}


def run(script, policy, days=1, seed=0):
    return TeamSim(PRESET_PROFILES[:3], policy, ScriptedBrain(script), days, seed).run()


class TestTeam(unittest.TestCase):
    def test_only_task_switches_cost_time_and_leftover_time_is_used(self):
        def script(member, _):
            open_tasks = [t for t in member.tasks if not t.done]
            return {
                "task_id": open_tasks[0].id,
                "next_task_id": open_tasks[1].id,
                "answers": [{"task_id": t.id, "number": t.value} for t in open_tasks if t.needs],
            }

        for member in run(script, ASYNC):
            started = sum(t.quarters_done > 0 for t in member.tasks)
            self.assertGreater(started, 1)
            spent = member.productive_quarters + started
            # A switch in the last quarter of an hour costs time without adding progress.
            self.assertIn(HOURS_PER_DAY * 4 - spent, (0, 1))

    def test_task_waits_for_its_number_and_then_completes_without_more_work(self):
        def script(member, situation):
            task = next(t for t in member.tasks if t.needs)
            answers = [{"task_id": task.id, "number": task.value}] if "16:00" in situation else []
            return {"task_id": "none" if task.work_finished else task.id, "answers": answers}

        sim = TeamSim(PRESET_PROFILES[:3], ASYNC, ScriptedBrain(script), 1, 0)
        for hour in range(HOURS_PER_DAY - 1):
            sim._work_hour(hour)
        self.assertTrue(all(member_metrics(m)["tasks_waiting"] == 1 for m in sim.team))
        sim._work_hour(HOURS_PER_DAY - 1)
        self.assertTrue(all(member_metrics(m)["tasks_done"] == 1 for m in sim.team))

    def test_wrong_answer_is_rejected_and_counted(self):
        def script(member, _):
            task = next(t for t in member.tasks if t.needs)
            return {"task_id": task.id, "answers": [{"task_id": task.id, "number": "1"}]}

        for member in run(script, ASYNC):
            self.assertEqual(member_metrics(member)["tasks_done"], 0)
            self.assertEqual(member.wrong_answers, HOURS_PER_DAY)

    def test_pull_messages_wait_until_opened_and_push_messages_do_not(self):
        def script(member, situation):
            if member.name == "Alex" and "Day 1, 10:00" in situation:
                return {"messages": [{"to": "Sam", "text": "ping"}]}
            return {"read_inbox": "14:00" in situation}

        alex, sam, robin = run(script, ASYNC)
        self.assertEqual((alex.messages_sent, sam.read_delays, robin.read_delays), (1, [4], []))
        _, sam, _ = run(script, SYNC)
        self.assertEqual(sam.read_delays, [1])

    def test_fact_travels_through_a_meeting(self):
        heard = {}

        def script(member, situation):
            heard.setdefault(member.name, []).append(situation)
            return {"say": f"{member.name}-fact"} if "Team meeting" in situation else {}

        run(script, MIXED)
        for name in ("Alex", "Sam", "Robin"):
            text = "\n".join(heard[name])
            for other in {"Alex", "Sam", "Robin"} - {name}:
                self.assertEqual(text.count(f"{other}-fact"), 2)
            self.assertNotIn(f"{name}-fact", text)

    def test_every_needed_fact_is_known_only_by_its_holder(self):
        team = build_team(PRESET_PROFILES, 2, random.Random(1))
        for member in team:
            for task in member.tasks:
                if task.needs:
                    holders = [m.name for m in team for _, topic, value in m.facts if (topic, value) == (task.needs, task.value)]
                    self.assertEqual(holders, [task.holder])
                    self.assertNotEqual(task.holder, member.name)

    def test_needs_and_facts_are_not_revealed_early(self):
        seen = {}

        def script(member, situation):
            seen.setdefault(member.name, []).append(situation)
            return {}

        team = run(script, ASYNC)
        for member in team:
            prompt = persona_prompt(member, team, ASYNC)
            self.assertNotIn(member.profile.name, prompt)
            self.assertNotIn("still needs", "".join(seen[member.name]))
            for hour, topic, value in member.facts:
                self.assertNotIn(topic, prompt)
                mentions = [h for h, s in enumerate(seen[member.name]) if topic in s and value in s]
                self.assertEqual(mentions, [hour])

    def test_schema_offers_only_own_tasks_and_teammates(self):
        team = build_team(PRESET_PROFILES[:3], 1, random.Random(1))
        props = decision_schema(team[0], team)["properties"]
        self.assertEqual(props["task_id"]["enum"], [t.id for t in team[0].tasks] + ["none"])
        self.assertEqual(props["messages"]["items"]["properties"]["to"]["enum"], ["Sam", "Robin", "everyone"])


if __name__ == "__main__":
    unittest.main()
