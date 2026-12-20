#!/usr/bin/env python3
"""Run a command on a real pseudo-terminal, answer prompts, record the transcript.

stdlib only. Usage:
  pty_run.py --timeout 90 --answers '[["Allow AgentSam","y"]]' -- cmd args...
Environment is inherited. Prints the raw terminal output (ANSI intact) and
exits with the command's exit code (124 on timeout).
"""
import argparse, json, os, pty, re, select, signal, sys, time

parser = argparse.ArgumentParser()
parser.add_argument('--timeout', type=float, default=90)
parser.add_argument('--answers', default='[]')
parser.add_argument('--cols', type=int, default=100)
parser.add_argument('command', nargs=argparse.REMAINDER)
args = parser.parse_args()
command = args.command[1:] if args.command and args.command[0] == '--' else args.command
answers = [(re.compile(p), k.encode().decode('unicode_escape').encode()) for p, k in json.loads(args.answers)]

pid, fd = pty.fork()
if pid == 0:
    os.environ['COLUMNS'] = str(args.cols)
    os.execvp(command[0], command)

import fcntl, struct, termios
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, args.cols, 0, 0))
buffer = b''
sent = set()
deadline = time.time() + args.timeout
status = None
while True:
    if time.time() > deadline:
        os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)
        sys.stdout.buffer.write(buffer); sys.stderr.write('\n[pty_run] timeout\n'); sys.exit(124)
    ready, _, _ = select.select([fd], [], [], 0.2)
    if ready:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            chunk = b''
        if not chunk:
            _, status = os.waitpid(pid, 0); break
        buffer += chunk
        text = re.sub(rb'\x1b\[[0-9;?]*[A-Za-z]', b'', buffer).decode('utf8', 'replace')
        for index, (pattern, keys) in enumerate(answers):
            if index not in sent and pattern.search(text):
                time.sleep(0.15); os.write(fd, keys); sent.add(index)
    else:
        done, status_ = os.waitpid(pid, os.WNOHANG)
        if done:
            status = status_; break
sys.stdout.buffer.write(buffer)
sys.exit(os.waitstatus_to_exitcode(status))
