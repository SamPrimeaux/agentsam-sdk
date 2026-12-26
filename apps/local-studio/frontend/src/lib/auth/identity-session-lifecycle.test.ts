import assert from 'node:assert/strict';
import test from 'node:test';
import { createIdentitySessionLifecycle } from './identity-session-lifecycle.ts';

test('Better Auth lifecycle refreshes canonical identity on focus, reconnect and cross-window invalidation, and cleans up', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const messages: string[] = [];
  Object.defineProperties(globalThis, {
    window: {configurable:true,value:window},
    document: {configurable:true,value:document},
    navigator: {configurable:true,value:{onLine:true}},
    localStorage: {configurable:true,value:{setItem(_key:string,value:string){messages.push(value)}}},
  });
  let reads=0;
  const lifecycle=createIdentitySessionLifecycle(async()=>{reads++});
  try {
    lifecycle.start();
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(reads,1);
    const storage = Object.assign(new Event('storage'),{key:'better-auth.message',newValue:JSON.stringify({event:'session',data:{trigger:'signout'}})});
    window.dispatchEvent(storage);
    assert.equal(reads,2);
    lifecycle.announce('signout');
    assert.equal(JSON.parse(messages[0]).data.trigger,'signout');
    assert.equal(JSON.parse(messages[0]).data.token,undefined);
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(storage);
    assert.equal(reads,2,'offline invalidation must not perform a network read');
    lifecycle.stop();
    window.dispatchEvent(storage);
    assert.equal(reads,2,'unmounted lifecycle cannot issue another read');
  } finally {
    lifecycle.stop();
    for (const [name, descriptor] of Object.entries({window:originalWindow,document:originalDocument,navigator:originalNavigator,localStorage:originalStorage})) {
      if (descriptor) Object.defineProperty(globalThis,name,descriptor);
      else Reflect.deleteProperty(globalThis,name);
    }
  }
});
