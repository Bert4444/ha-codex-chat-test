import json
import unittest
from answer_reader import parse


def event(kind, **data):
    return json.dumps({"type":"event_msg","payload":{"type":kind,**data}})


class ReaderTests(unittest.TestCase):
    def test_only_completed_answers(self):
        result = parse([event("task_started"), event("user_message", message="Question"),
                        event("agent_reasoning", text="Hidden"), event("exec_command_end", output="Hidden"),
                        event("agent_message", message="Intermediate"),
                        event("task_complete", turn_id="1", last_agent_message="Answer")])
        self.assertEqual(result["messages"], [{"role":"user","text":"Question"},{"role":"assistant","text":"Answer"}])
        self.assertTrue(result["success"])
        self.assertFalse(result["busy"])

    def test_running_and_error(self):
        self.assertTrue(parse([event("task_started")])["busy"])
        result = parse([event("task_started"), event("task_complete", turn_id="2", last_agent_message="Incomplete", error={"message":"failure"})])
        self.assertFalse(result["success"])
        self.assertEqual(result["messages"], [])

    def test_paginated_prompt(self):
        result = parse([event("task_started"), event("item_completed", item={"type":"UserMessage","content":[{"type":"text","text":"Hi"}]}),
                        event("task_complete", turn_id="3", last_agent_message="Hello")])
        self.assertEqual(result["messages"][0]["text"], "Hi")

    def test_rollback(self):
        result = parse([event("task_complete", turn_id="1", last_agent_message="Removed"), event("thread_rolled_back")])
        self.assertEqual(result["messages"], [])


if __name__ == "__main__":
    unittest.main()
