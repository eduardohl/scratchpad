import random
import unittest

from sim.agent import checking_interval_blocks, context_switch_penalty_blocks
from sim.communication import POLICIES, CommunicationPolicy, schedule_meetings
from sim.agent import Agent
from sim.engine import BLOCKS_PER_DAY, run_scenario
from sim.profiles import PRESET_PROFILES
from sim.tasks import Task


class TestDeterminism(unittest.TestCase):
    def test_same_seed_same_result(self):
        profile = PRESET_PROFILES[0]
        policy = POLICIES[0]
        a = run_scenario(profile, policy, days=5, seed=42)
        b = run_scenario(profile, policy, days=5, seed=42)
        self.assertEqual(a, b)

    def test_different_seed_can_differ(self):
        profile = PRESET_PROFILES[0]
        policy = POLICIES[0]
        results = {run_scenario(profile, policy, days=5, seed=s) for s in range(5)}
        self.assertGreater(len(results), 1)


class TestTraitFormulas(unittest.TestCase):
    def test_immediate_response_enforced(self):
        profile = PRESET_PROFILES[0]
        self.assertEqual(checking_interval_blocks(profile, enforce_immediate=True), 1)

    def test_interval_in_bounds(self):
        for profile in PRESET_PROFILES:
            interval = checking_interval_blocks(profile, enforce_immediate=False)
            self.assertGreaterEqual(interval, 1)
            self.assertLessEqual(interval, 8)

    def test_penalty_in_bounds(self):
        for profile in PRESET_PROFILES:
            penalty = context_switch_penalty_blocks(profile)
            self.assertGreaterEqual(penalty, 0)
            self.assertLessEqual(penalty, 3)


class TestScenarioSanity(unittest.TestCase):
    def test_results_are_non_negative(self):
        for profile in PRESET_PROFILES:
            for policy in POLICIES:
                result = run_scenario(profile, policy, days=10, seed=1)
                self.assertGreaterEqual(result.focus_blocks, 0)
                self.assertGreaterEqual(result.tasks_completed, 0)
                self.assertGreaterEqual(result.interruptions, 0)
                self.assertGreaterEqual(result.end_stress, 0)

    def test_sync_heavy_has_more_interruptions_than_async_default(self):
        profile = PRESET_PROFILES[0]
        sync_heavy = next(p for p in POLICIES if p.name == "Sync-Heavy")
        async_default = next(p for p in POLICIES if p.name == "Async-Default")
        seeds = range(10)
        sync_interruptions = sum(run_scenario(profile, sync_heavy, days=10, seed=s).interruptions for s in seeds)
        async_interruptions = sum(run_scenario(profile, async_default, days=10, seed=s).interruptions for s in seeds)
        self.assertGreater(sync_interruptions, async_interruptions)

    def test_every_message_is_handled_or_reported_unanswered(self):
        for profile in PRESET_PROFILES:
            for policy in POLICIES:
                r = run_scenario(profile, policy, days=10, seed=3)
                self.assertEqual(r.messages_handled + r.messages_unanswered, policy.async_messages_per_day * 10)

    def test_stress_stays_in_unit_range(self):
        for profile in PRESET_PROFILES:
            for policy in POLICIES:
                self.assertLessEqual(run_scenario(profile, policy, days=60, seed=1).end_stress, 1.0)

    def test_meetings_do_not_overlap(self):
        for policy in POLICIES:
            for seed in range(20):
                starts = schedule_meetings(random.Random(seed), policy, BLOCKS_PER_DAY)
                self.assertEqual(len(starts), policy.meetings_per_day)
                for a, b in zip(starts, starts[1:]):
                    self.assertGreaterEqual(b - a, policy.meeting_length_blocks)

    def test_full_penalty_is_charged_after_a_meeting(self):
        one_meeting = CommunicationPolicy("One", 1, 2, 0)
        for profile in PRESET_PROFILES:
            for seed in range(20):
                start = schedule_meetings(random.Random(seed), one_meeting, BLOCKS_PER_DAY)[0]
                agent = Agent(profile, [Task(id=1, effort_blocks=1000)])
                stats = agent.simulate_day(random.Random(seed), one_meeting, 0, BLOCKS_PER_DAY)
                lost = min(context_switch_penalty_blocks(profile), BLOCKS_PER_DAY - start - 2)
                self.assertEqual(stats.focus_blocks, BLOCKS_PER_DAY - 2 - lost)

    def test_agents_never_run_out_of_work(self):
        no_interruptions = CommunicationPolicy("Quiet", 0, 2, 0)
        r = run_scenario(PRESET_PROFILES[0], no_interruptions, days=30, seed=1)
        self.assertEqual(r.focus_blocks, 30 * BLOCKS_PER_DAY)


if __name__ == "__main__":
    unittest.main()
