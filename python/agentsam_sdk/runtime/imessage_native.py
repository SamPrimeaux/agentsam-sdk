"""Messages.app transport. Same local authority, state and HTTP contract as Go."""
import json
from contextlib import closing
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

class IMessageError(ValueError):
    def __init__(self, code, status, message):
        super().__init__(message)
        self.code, self.status = code, status

def fail(code, status, message):
    raise IMessageError(code,status,message)

def normalize_handle(value):
    value=str(value).strip().lower()
    if "@" not in value:
        value=("+" if value.startswith("+") else "")+"".join(c for c in value if c.isascii() and c.isdigit())
    return value

def validate_handle(value):
    value=normalize_handle(value)
    if not re.fullmatch(r"[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}|\+?[0-9]{7,15}",value):
        fail("invalid_handle",400,"Enter a valid email address or phone number")
    return value

def attributed_text(raw):
    if not raw: return ""
    marker=raw.find(b"NSString")
    if marker<0: return ""
    start=marker+8
    marker=raw.find(b"+",start,start+9)
    if marker<0 or marker+1>=len(raw): return ""
    i=marker+1
    n=raw[i]; i+=1
    if n in (0x81,0x82):
        size=2 if n==0x81 else 4
        if i+size>len(raw): return ""
        n=int.from_bytes(raw[i:i+size],"little"); i+=size
    if i+n>len(raw): return ""
    try: return raw[i:i+n].decode().strip()
    except UnicodeError: return ""

SEND_SCRIPT = """on run argv
set theHandle to item 1 of argv
set theText to item 2 of argv
tell application "Messages"
set svc to 1st service whose service type = iMessage
set theBuddy to buddy theHandle of svc
send theText to theBuddy
end tell
end run"""

class IMessageService:
    def __init__(self, state_path, db=None, platform=None, runner=None):
        self.path=Path(state_path)
        self.db=Path(db) if db is not None else Path.home()/"Library/Messages/chat.db"
        self.platform=platform or sys.platform
        self.runner=runner or subprocess.run
        self.lock=threading.RLock()
        self.automation="unknown"

    def _load(self):
        try:
            state=json.loads(self.path.read_text())
        except FileNotFoundError:
            state={}
        except (OSError,ValueError):
            fail("imessage_state_invalid",500,"Cannot read the local Messages transport configuration")
        return {"checkpoint":int(state.get("checkpoint",0)), "self_handle":str(state.get("self_handle","")), "allowed_handles":list(state.get("allowed_handles",[]))}

    def _save(self,state):
        self.path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        fd,tmp=tempfile.mkstemp(dir=self.path.parent,prefix=".imessage-")
        try:
            with os.fdopen(fd,"w") as f: json.dump(state,f)
            os.replace(tmp,self.path)
        finally:
            if os.path.exists(tmp): os.unlink(tmp)

    def _platform(self):
        if self.platform!="darwin":
            fail("unsupported_platform",503,"Messages.app requires macOS")

    def _query(self,query,args=()):
        self._platform()
        try:
            self.db.stat()
        except FileNotFoundError:
            fail("messages_not_configured",503,"Configure Messages.app on this Mac")
        except PermissionError:
            fail("needs_full_disk_access",424,"Grant this daemon Full Disk Access in macOS Settings")
        try:
            with closing(sqlite3.connect(self.db.as_uri()+"?mode=ro",uri=True,timeout=5)) as db:
                return db.execute(query,args).fetchall()
        except sqlite3.OperationalError as exc:
            if any(x in str(exc).lower() for x in ("unable to open","authorization","permission","not authorized")):
                fail("needs_full_disk_access",424,"Grant this daemon Full Disk Access in macOS Settings")
            fail("imessage_error",500,"Messages database could not be queried")

    def _self(self):
        rows=self._query("SELECT account_login FROM chat WHERE account_login IS NOT NULL AND account_login != '' GROUP BY account_login ORDER BY count(*) DESC LIMIT 1")
        if not rows:return ""
        value=rows[0][0]
        return normalize_handle(value[2:] if len(value)>2 and value[1]==":" else value)

    def status(self):
        with self.lock:
            state=self._load()
            result=dict(platform=self.platform,can_send=False,can_receive=False,blockers=[],full_disk_access="unknown",automation=self.automation,**state)
            if self.platform!="darwin":
                result["blockers"].append("unsupported_platform")
                return result
            try:
                handle=self._self()
                result["full_disk_access"]="granted"
                result["can_receive"]=True
                if handle and handle!=state["self_handle"]:
                    state["self_handle"]=handle; self._save(state); result["self_handle"]=handle
            except IMessageError as exc:
                result["blockers"].append(exc.code)
                if exc.code=="needs_full_disk_access": result["full_disk_access"]="denied"
                if exc.code=="messages_not_configured": return result
            if self.automation=="denied": result["blockers"].append("needs_automation_permission")
            result["can_send"]=self.automation!="denied" and bool(shutil.which("osascript") or self.runner is not subprocess.run)
            return result

    def config(self,handles=None):
        with self.lock:
            state=self._load()
            if handles is not None:
                if not isinstance(handles,list): fail("invalid_handle",400,"allowed_handles must be a list")
                state["allowed_handles"]=sorted(set(validate_handle(h) for h in handles)); self._save(state)
            return state["allowed_handles"]

    def ack(self,row_id):
        with self.lock:
            state=self._load()
            state["checkpoint"]=max(state["checkpoint"],int(row_id)); self._save(state)
            return state["checkpoint"]

    def inbound(self,after=None,limit=200):
        self._platform()
        with self.lock:
            after=max(0,int(after if after is not None else self._load()["checkpoint"]))
        limit=max(1,min(int(limit or 200),200))
        rows=self._query("SELECT m.ROWID, COALESCE(h.id,''), COALESCE(m.text,''), m.attributedBody, COALESCE(m.service,''), COALESCE(m.date,0) FROM message m LEFT JOIN handle h ON h.ROWID=m.handle_id WHERE m.is_from_me=0 AND m.ROWID>? ORDER BY m.ROWID LIMIT ?",(after,limit))
        messages=[]; next_id=after
        for row_id,handle,text,raw,service,date in rows:
            next_id=row_id
            text=text.strip() or attributed_text(raw)
            if not text: continue
            at=0 if not date else int(date/1_000_000_000 if date>1_000_000_000_000 else date)+978307200
            messages.append(dict(row_id=row_id,handle=normalize_handle(handle),text=text,service=service,at=at))
        return dict(messages=messages,next=next_id)

    def send(self,to,text):
        self._platform()
        if not isinstance(text,str) or not text.strip() or len(text.encode())>4000 or "\0" in text:
            fail("invalid_text",400,"Provide a non-empty message up to 4000 bytes")
        with self.lock:
            state=self._load()
            if not to:
                to=state["self_handle"]
                if not to:
                    try: to=self._self()
                    except IMessageError: to=""
                    if not to: fail("self_handle_unknown",400,"Messages account handle could not be discovered")
                    state["self_handle"]=to; self._save(state)
            to=validate_handle(to)
            if to!=state["self_handle"] and to not in state["allowed_handles"]:
                fail("handle_not_allowed",403,"Recipient is not in the local Messages allowlist")
            try:
                result=self.runner(["osascript","-e",SEND_SCRIPT,to,text.strip()],capture_output=True,text=True,timeout=25)
            except (OSError,subprocess.TimeoutExpired):
                fail("imessage_error",503,"Messages automation did not complete")
            if result.returncode:
                if "-1743" in result.stderr or "not authorized" in result.stderr.lower():
                    self.automation="denied"
                    fail("needs_automation_permission",424,"Grant this daemon permission to automate Messages in macOS Settings")
                fail("imessage_error",500,"Messages.app rejected the send")
            self.automation="granted"
            return dict(ok=True)

    def invoke(self,operation,data):
        if operation=="status": return dict(ok=True,status=self.status())
        if operation=="send": return self.send(data.get("to"),data.get("text"))
        if operation=="inbound": return dict(ok=True,**self.inbound(data.get("after"),data.get("limit",200)))
        if operation=="ack": return dict(ok=True,checkpoint=self.ack(data["row_id"]))
        if operation=="config": return dict(ok=True,allowed_handles=self.config(data.get("allowed_handles")))
        fail("not_found",404,"Unknown Messages operation")
