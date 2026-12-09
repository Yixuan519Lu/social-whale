import asyncio
import importlib.util
from pathlib import Path
from types import SimpleNamespace as Obj
import sys
import time
import unittest
from unittest.mock import patch


sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("inbox", Path(__file__).resolve().parents[1] / "lib/tieba-inbox.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Rows(list):
    err = None


class InboxTest(unittest.TestCase):
    def test_reply_and_mention_are_deduplicated_and_self_and_old_messages_ignored(self):
        now = int(time.time())
        def row(pid, author, at, kind):
            return Obj(pid=pid, author_id=author, create_time=at, text="hi", fname="test", thread=Obj(tid=45),
                       user=Obj(nick_name_new="whale", user_name="user", portrait="p"), content_type=Obj(name=kind))

        class Client:
            def __init__(self, session):
                assert session == "fixture"
            async def __aenter__(self):
                return self
            async def __aexit__(self, *_):
                pass
            async def get_self_info(self):
                return Obj(user_id=1)
            async def get_replys(self):
                return Rows([row(11, 2, now, "COMMENT"), row(12, 1, now, "POST"), row(13, 2, now - 600, "POST")])
            async def get_ats(self):
                return Rows([row(11, 2, now, "COMMENT"), row(14, 3, now, "POST")])
            async def get_comments(self, tid, pid, *, is_comment):
                assert (tid, pid, is_comment) == (45, 11, True)
                result = Rows([Obj(pid=11)])
                result.post = Obj(pid=9)
                return result
            async def get_fid(self, fname):
                return 8

        with patch.dict(sys.modules, {"aiotieba": Obj(Client=Client)}):
            rows = asyncio.run(module.inbox({"session":"fixture", "since":(now-30)*1000}))
        self.assertEqual([(r["pid"], r["root"]) for r in rows], [("11","9"), ("14","14")])


if __name__ == "__main__":
    unittest.main()
