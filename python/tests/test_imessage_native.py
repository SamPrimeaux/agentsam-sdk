import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from agentsam_sdk.runtime.imessage_native import IMessageService, IMessageError

class IMessageContractTest(unittest.TestCase):
    def test_transport_permissions_allowlist_and_checkpoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            db=root/"chat.db"
            with sqlite3.connect(db) as cx:
                cx.executescript("""CREATE TABLE chat(account_login TEXT); INSERT INTO chat VALUES ('E:owner@example.com');
                CREATE TABLE handle(id TEXT); INSERT INTO handle VALUES ('friend@example.com');
                CREATE TABLE message(handle_id INTEGER,text TEXT,attributedBody BLOB,service TEXT,date INTEGER,is_from_me INTEGER);
                INSERT INTO message VALUES (1,'hello',NULL,'iMessage',1,0);
                INSERT INTO message VALUES (1,'',NULL,'iMessage',2,0);""")
            sent=[]
            def runner(argv,**kwargs):
                sent.append(argv)
                return SimpleNamespace(returncode=0,stderr="")
            service=IMessageService(root/"imessage.json",db,"darwin",runner)
            self.assertTrue(service.status()["can_receive"])
            self.assertEqual(service.status()["self_handle"],"owner@example.com")
            with self.assertRaises(IMessageError) as err: service.send("friend@example.com","test")
            self.assertEqual(err.exception.code,"handle_not_allowed")
            self.assertEqual(sent,[])
            service.config(["Friend@example.com"])
            service.send("friend@example.com","test")
            self.assertEqual(sent[0][-2:],["friend@example.com","test"])
            rows=service.inbound()
            self.assertEqual(rows["messages"][0]["text"],"hello")
            self.assertEqual(rows["next"],2)
            service.ack(rows["next"])
            restarted=IMessageService(root/"imessage.json",db,"darwin",runner)
            self.assertEqual(restarted.inbound()["messages"],[])
            self.assertEqual(restarted.config(),["friend@example.com"])
            def denied(*args,**kwargs): return SimpleNamespace(returncode=1,stderr="-1743 not authorized")
            restarted.runner=denied
            with self.assertRaises(IMessageError) as err: restarted.send("friend@example.com","test")
            self.assertEqual(err.exception.status,424)
            self.assertEqual(restarted.status()["automation"],"denied")
