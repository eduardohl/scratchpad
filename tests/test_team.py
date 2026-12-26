import json
import random
import unittest
from collections import defaultdict

from sim.decisions import _ADVANTAGES, OPEN_HOURS, build_decisions
from sim.learned_brain import HABITS_FILE, LearnedBrain, Recorder, states
from sim.profiles import PRESET_PROFILES
from sim.team import (
    HOURS_PER_DAY,
    NAMES,
    TEAM_POLICIES,
    TeamSim,
    build_team,
    decision_schema,
    member_metrics,
    persona_prompt,
    team_metrics,
)

SYNC, ASYNC, MIXED = TEAM_POLICIES
IDLE = dict(reason="", read_inbox=False, task_id="none", next_task_id="none", answers=[], votes=[], messages=[], say="", stress=5, focus=5)


class ScriptedBrain:
    """Calls `script(member, situation)` and fills in idle defaults."""

    def __init__(self, script):
        self.script = script

    def decide(self, member, situation):
        return {**IDLE, **self.script(member, situation)}


def run(script, policy, days=1, seed=0):
    return TeamSim(PRESET_PROFILES[:3], policy, ScriptedBrain(script), days, seed, decisions_per_day=0).run()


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
            prompt = persona_prompt(member, team, ASYNC, [])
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


    def test_numbers_can_be_entered_during_a_meeting(self):
        def script(member, situation):
            task = next(t for t in member.tasks if t.needs)
            answers = [{"task_id": task.id, "number": task.value}] if "Team meeting" in situation else []
            return {"task_id": "none" if task.work_finished else task.id, "answers": answers}

        for member in run(script, MIXED):
            self.assertEqual(member_metrics(member)["tasks_done"], 1)


def net_scores(points, options):
    """Advantages minus disadvantages per option, counting each distinct point once."""
    scores = dict.fromkeys(options, 0)
    for option, text in (p.split(" ", 1) for p in set(points)):
        scores[option] += 1 if text in _ADVANTAGES else -1
    return scores


class TestDecisions(unittest.TestCase):
    def test_best_option_only_shows_when_points_are_pooled(self):
        for size in (3, 4, 5):
            for seed in range(20):
                names = NAMES[:size]
                for d in build_decisions(names, 2, HOURS_PER_DAY, 2, random.Random(seed)):
                    pooled = net_scores([p for heard in d.points.values() for _, p in heard], d.options)
                    self.assertTrue(all(pooled[d.best] > s for o, s in pooled.items() if o != d.best))
                    self.assertNotIn(d.best, d.favorites.values())
                    for heard in d.points.values():
                        self.assertTrue(all(d.opens_at <= hour < d.closes_at for hour, _ in heard))
                        alone = net_scores([p for _, p in heard], d.options)
                        self.assertTrue(any(alone[o] > alone[d.best] for o in d.options))

    def run_votes(self, policy, choose):
        """Everyone votes `choose(member, decision)` each turn. Returns the finished simulation."""
        def script(member, _):
            return {"votes": [{"decision_id": d.id, "option": choose(member, d)} for d in sim.decisions if d.is_open]}

        sim = TeamSim(PRESET_PROFILES[:4], policy, ScriptedBrain(script), 2, 0)
        sim.run()
        return sim

    def test_votes_decide_and_open_decisions_all_close(self):
        for policy in TEAM_POLICIES:
            right = self.run_votes(policy, lambda member, d: d.best)
            self.assertEqual(
                team_metrics(right.decisions),
                {"team_decisions_right": 1, "team_private_points_shared": 0, "team_hours_not_right": 0, "team_decisions_none": 0},
            )
            self.assertFalse(any(d.is_open for d in right.decisions))

    def test_half_the_votes_is_not_enough(self):
        def split(member, d):
            return d.best if member.name in ("Alex", "Sam") else next(o for o in d.options if o != d.best)

        result = team_metrics(self.run_votes(ASYNC, split).decisions)
        self.assertEqual(
            result,
            {"team_decisions_right": 0, "team_private_points_shared": 0, "team_hours_not_right": OPEN_HOURS, "team_decisions_none": 1},
        )

    def test_sharing_counts_only_points_a_member_passed_on_themselves(self):
        def script(member, _):
            if member.name != "Alex":
                return {}
            points = [p for d in sim.decisions if d.is_open for _, p in d.points["Alex"]]
            return {"messages": [{"to": "everyone", "text": ". ".join(points)}]} if points else {}

        sim = TeamSim(PRESET_PROFILES[:4], ASYNC, ScriptedBrain(script), 2, 0)
        sim.run()
        for d in sim.decisions:
            # Seven private points in a team of four, of which Alex has one or two.
            self.assertIn(round(d.private_points_shared * 7, 6), (1, 2))

    def test_easier_decisions_change_only_favorites_and_timing(self):
        names = ["Alex", "Sam", "Robin", "Kim"]
        for seed in range(20):
            hard = build_decisions(names, 2, HOURS_PER_DAY, 2, random.Random(seed))
            easy = build_decisions(names, 2, HOURS_PER_DAY, 2, random.Random(seed), False, True)
            for h, e in zip(hard, easy, strict=True):
                self.assertEqual((h.subject, h.options, h.best, h.opens_at), (e.subject, e.options, e.best, e.opens_at))
                self.assertEqual(e.favorites, {})
                for name in names:
                    self.assertEqual([p for _, p in h.points[name]], [p for _, p in e.points[name]])
                    self.assertEqual({hour for hour, _ in e.points[name]}, {e.opens_at})

    def test_each_wrong_option_has_one_deal_breaker_known_to_one_person(self):
        names = ["Alex", "Sam", "Robin", "Kim"]
        for seed in range(20):
            for d in build_decisions(names, 2, HOURS_PER_DAY, 2, random.Random(seed), deal_breakers=True):
                found = [(name, p.split()[0], h) for name in names for h, p in d.points[name] if " breaks our " in p]
                self.assertEqual({option for _, option, _ in found}, set(d.options) - {d.best})
                self.assertEqual(len(found), 2)
                self.assertEqual(len({name for name, _, _ in found}), 2)
                self.assertTrue(all(d.opens_at <= h < d.closes_at for _, _, h in found))

    def test_false_warnings_hit_the_best_option_and_someone_else_can_correct_them(self):
        names = ["Alex", "Sam", "Robin", "Kim"]
        for seed in range(20):
            plain = build_decisions(names, 2, HOURS_PER_DAY, 2, random.Random(seed), deal_breakers=True)
            mixed = build_decisions(names, 2, HOURS_PER_DAY, 2, random.Random(seed), deal_breakers=True, false_warnings=True)
            self.assertEqual(sum(d.false_warning for d in mixed), 2)
            for p, d in zip(plain, mixed, strict=True):
                added = [(name, point) for name in names for point in d.points[name] if point not in p.points[name]]
                if not d.false_warning:
                    self.assertEqual(added, [])
                    continue
                self.assertEqual(len({name for name, _ in added}), 2)
                warning, correction = sorted((point for _, (_, point) in added), key=lambda text: "does not" in text)
                rule = warning.removeprefix(f"{d.best} breaks ")
                self.assertEqual(correction, f"{d.best} passed the check, so it does not break {rule}")
                self.assertEqual(sum(rule in point for points in p.points.values() for _, point in points), 0)

    def test_right_decisions_are_split_by_false_warning(self):
        def vote_best(member, _):
            return {"votes": [{"decision_id": d.id, "option": d.best} for d in sim.decisions if d.is_open and not d.false_warning]}

        sim = TeamSim(PRESET_PROFILES[:4], ASYNC, ScriptedBrain(vote_best), 2, 0, deal_breakers=True, false_warnings=True)
        sim.run()
        result = team_metrics(sim.decisions)
        self.assertEqual(result["team_right_without_false_warning"], 1)
        self.assertEqual(result["team_right_with_false_warning"], 0)

    def test_habits_can_be_learned_back_from_a_free_run(self):
        habits = json.loads(HABITS_FILE.read_text())["both/mixed"]
        flags = {"personal_favorites": False, "deal_breakers": True, "false_warnings": True}

        def play(brain, log=lambda event: None):
            sim = TeamSim(PRESET_PROFILES[:4], ASYNC, brain, 2, 0, log=log, **flags)
            brain.team, brain.decisions = sim.team, sim.decisions
            sim.run()
            return sim

        log = []
        original = play(LearnedBrain(habits, 0), log.append)
        counts, choices = defaultdict(lambda: [0, 0]), defaultdict(int)
        replayed = play(Recorder(log, counts, choices))
        self.assertEqual([d.votes for d in original.decisions], [d.votes for d in replayed.decisions])
        self.assertEqual(sum(choices.values()), sum(len(e["decision"]["votes"]) for e in log))
        self.assertTrue(all(happened <= possible for happened, possible in counts.values()))

    def test_warnings_and_corrections_are_told_apart(self):
        warning, correction = "Hazel breaks our safety rules", "Hazel passed the check, so it does not break our safety rules"
        self.assertTrue(states("I heard Hazel breaks the safety rules.", warning))
        self.assertFalse(states("Hazel breaks privacy rules. Cedar breaks safety rules.", warning))
        self.assertTrue(states("Good news: Hazel passed the safety check.", correction))
        self.assertFalse(states("Good news: Hazel passed the safety check.", warning))

    def test_nobody_is_told_a_favorite_when_there_are_none(self):
        log = []
        TeamSim(PRESET_PROFILES[:4], ASYNC, ScriptedBrain(lambda *_: {}), 1, 0, personal_favorites=False, log=log.append).run()
        self.assertTrue(any("joint decision to make" in e["situation"] for e in log))
        self.assertFalse(any("suit you personally" in e["situation"] for e in log))

    def test_unknown_options_are_not_counted(self):
        sim = self.run_votes(ASYNC, lambda member, d: "Nonsense")
        self.assertTrue(all(not d.votes for d in sim.decisions))


if __name__ == "__main__":
    unittest.main()
