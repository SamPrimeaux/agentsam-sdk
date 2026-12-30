#!/usr/bin/env python3
# Local macOS/Linux PTY conformance. Uses a synthetic canary only.
import os, pty, select, time, signal, fcntl, termios, struct
from pathlib import Path
os.chdir(Path(__file__).resolve().parents[2])
canary = b'synthetic-agent-canary-9c728a'
pid, fd = pty.fork()
if pid == 0:
    os.execvp('node', ['node', '--input-type=module', '-e', '''
import readline from 'node:readline';
import {password,isCancel} from '@clack/prompts';
import {withSelectorInput} from './src/commands/shell.js';
const rl=readline.createInterface({input:process.stdin,output:process.stdout,terminal:true});
const lines=[]; rl.on('line',l=>lines.push(l));
const value=await withSelectorInput({rl},()=>password({message:'Synthetic protected credential',mask:'•'}));
console.log('RESULT_CANCELLED='+isCancel(value)+' HISTORY_CLEAR='+(!rl.history.join('').includes('synthetic-agent-canary'))+' LINE_CLEAR='+(!rl.line.includes('synthetic-agent-canary'))+' DISPATCH_CLEAR='+(!lines.join('').includes('synthetic-agent-canary')));
rl.close();
'''])
output=bytearray()
def pump(seconds):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        r,_,_=select.select([fd],[],[],max(0,min(.1,end-time.monotonic())))
        if r:
            try: data=os.read(fd,65536)
            except OSError: return
            if not data: return
            output.extend(data)
try:
    fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',65,132,0,0))
    for _ in range(20):
        pump(.25)
        if b'Synthetic protected credential' in output: break
    assert b'Synthetic protected credential' in output, 'did not reach synthetic prompt'
    os.write(fd,canary);pump(.35)
    fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',30,48,0,0))
    pump(.35);os.write(fd,b'\x03')
    for _ in range(20):
        pump(.25)
        if b'RESULT_CANCELLED' in output: break
    expected=b'RESULT_CANCELLED=true HISTORY_CLEAR=true LINE_CLEAR=true DISPATCH_CLEAR=true'
    assert canary not in output and expected in output, 'protected selector verification failed'
    print('PASS: real PTY typed synthetic canary, resized 132x65 to 48x30, cancelled; no echo, history, line or dispatch leak.')
finally:
    try: os.kill(pid,signal.SIGTERM)
    except ProcessLookupError: pass
    os.waitpid(pid,0)
    os.close(fd)
