/** Explicit Node host bindings. The portable RPC client has no native imports. */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import net from 'node:net';
import WebSocket from 'ws';
import { createRuntimeRpcClient } from './rpc.js';

export function spawnRuntimeRpc(binary,{args=[],env=process.env,cwd,stderr='inherit',clientOptions}={}){
  if(typeof binary!=='string'||!binary)throw new TypeError('agentsamd binary required');
  const process=spawn(binary,['rpc','--listen','stdio://',...args],{env,cwd,stdio:['pipe','pipe',stderr]});
  const lines=createInterface({input:process.stdout,crlfDelay:Infinity});
  const transport={
    send(text){return new Promise((resolve,reject)=>process.stdin.write(text+'\n',err=>err?reject(err):resolve()));},
    subscribe(message,close){
      lines.on('line',message);
      process.on('error',close);process.on('exit',()=>close());
      process.stdin.on('error',close);
      return ()=>{lines.removeListener('line',message)};
    },
    close(){lines.close();process.stdin.end();process.kill();},
  };
  return createRuntimeRpcClient(transport,clientOptions);
}

export async function connectRuntimeRpc(endpoint,{token,clientOptions}={}){
  if(typeof token!=='string'||!token.trim()||/[\s,]/.test(token))throw new TypeError('RPC bearer credential required');
  const url=new URL(endpoint);
  let socket;
  if(url.protocol==='unix:'){
    if(url.host||!url.pathname.startsWith('/')||url.search||url.hash)throw new TypeError('absolute Unix socket path required');
    socket=new WebSocket('ws://localhost/rpc',{headers:{Authorization:'Bearer '+token},createConnection:()=>net.connect(decodeURIComponent(url.pathname)),maxPayload:8<<20});
  }else{
    if(!['ws:','wss:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new TypeError('invalid RPC WebSocket URL');
    if(url.protocol==='ws:'&&!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw new TypeError('plaintext RPC WebSocket requires loopback');
    if(url.pathname==='/'||url.pathname==='')url.pathname='/rpc';
    socket=new WebSocket(url,{headers:{Authorization:'Bearer '+token},maxPayload:8<<20,handshakeTimeout:5000,followRedirects:false});
  }
  await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  const transport={
    send(text){return new Promise((resolve,reject)=>socket.send(text,{binary:false},error=>error?reject(error):resolve()));},
    subscribe(message,close){
      const onMessage=(value,binary)=>{if(binary){close(new Error('RPC response must be text'));socket.close();return}message(value.toString('utf8'));};
      socket.on('message',onMessage);socket.on('close',()=>close());socket.on('error',close);
      return ()=>socket.off('message',onMessage);
    },
    close(){socket.close();},
  };
  return createRuntimeRpcClient(transport,clientOptions);
}
