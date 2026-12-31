import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
const data = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  },
  configurable: true,
});
const { terminalSessionDisplayTitles, useTerminalSessionStore } = await import("./work/terminal-sessions.ts");

const store = useTerminalSessionStore;
beforeEach(() => {
  store.setState({
    executionProfiles: [],
    defaultExecutionProfileId: undefined,
    sessions: [{
      id: "term_local_1", title: "Terminal", connectionId: "runtime-auto",
      lane: "local", ptySlot: 0, state: "disconnected",
    }],
    activeSessionId: "term_local_1",
    splitView: false,
    secondarySessionId: null,
    gridView: false,
    gridSessionIds: [],
    gridColumnFraction: 0.5,
    gridFirstRowFraction: 1 / 3,
  });
});

test("five independent sessions can be tiled without duplicated mounts", () => {
  store.getState().setGridView(true);
  assert.deepEqual(store.getState().gridSessionIds, ["term_local_1"]);
  for (let i = 0; i < 4; i++) store.getState().createSession();
  const state = store.getState();
  assert.equal(state.gridSessionIds.length, 5);
  assert.equal(new Set(state.gridSessionIds).size, 5);
  assert.equal(state.activeSessionId, state.gridSessionIds.at(-1));
  assert.equal(state.splitView, false);
});

test("replacing a tile keeps five unique sessions and preserves existing PTYs", () => {
  store.getState().setGridView(true);
  for (let i = 0; i < 5; i++) store.getState().createSession();
  const sixth = store.getState().activeSessionId;
  assert.ok(store.getState().gridSessionIds.includes(sixth));
  const initialCount = store.getState().sessions.length;
  store.getState().setGridSession(1, "term_local_1");
  assert.equal(new Set(store.getState().gridSessionIds).size, 5);
  assert.equal(store.getState().gridSessionIds[1], "term_local_1");
  assert.equal(store.getState().sessions.length, initialCount);
});

test("closing a tile removes its visibility without deleting another session", () => {
  store.getState().setGridView(true);
  const a = store.getState().createSession();
  const b = store.getState().createSession();
  store.getState().closeSession(a);
  assert.deepEqual(store.getState().gridSessionIds, ["term_local_1", b]);
  assert.ok(store.getState().sessions.some((s) => s.id === b));
});

test("returning to split or single layout preserves terminal sessions", () => {
  const second = store.getState().createSession();
  store.getState().setGridView(true);
  store.getState().setSplitView(true);
  assert.equal(store.getState().gridView, false);
  assert.equal(store.getState().splitView, true);
  store.getState().setSplitView(false);
  assert.equal(store.getState().splitView, false);
  assert.equal(store.getState().sessions.length, 2);
  assert.equal(store.getState().activeSessionId, second);
});


test("tile size preferences are bounded and independent of window dimensions", () => {
  store.getState().setGridColumnFraction(0.71);
  store.getState().setGridFirstRowFraction(0.4);
  assert.equal(store.getState().gridColumnFraction, 0.71);
  assert.equal(store.getState().gridFirstRowFraction, 0.4);
  store.getState().setGridColumnFraction(5);
  store.getState().setGridFirstRowFraction(-3);
  assert.equal(store.getState().gridColumnFraction, 0.78);
  assert.equal(store.getState().gridFirstRowFraction, 0.2);
});

test("per-pane companion presentation survives duplication without affecting adjacent PTYs", () => {
  const first = store.getState().createSession();
  const second = store.getState().createSession();
  store.getState().patchSession(first, { companionId: "geaux", animationStateId: "thinking" });
  store.getState().patchSession(second, { companionId: "nyra", animationStateId: "working" });
  const cloned = store.getState().duplicateSession(first);
  const sessions = store.getState().sessions;
  const copy = sessions.find((session) => session.id === cloned);
  const other = sessions.find((session) => session.id === second);
  assert.equal(copy?.companionId, "geaux");
  assert.equal(copy?.animationStateId, "thinking");
  assert.equal(other?.companionId, "nyra");
  assert.equal(other?.animationStateId, "working");
  assert.notEqual(copy?.id, first);
  assert.notEqual(copy?.ptySlot, sessions.find((session) => session.id === first)?.ptySlot);
});

test("saved scenes can be assigned independently of companion animations in each terminal", () => {
  const a = store.getState().createSession();
  const b = store.getState().createSession();
  store.getState().patchSession(a, { sceneId: 'scene_a', companionId: undefined, animationStateId: undefined });
  store.getState().patchSession(b, { companionId: 'geaux', animationStateId: 'idle' });
  const duplicate = store.getState().duplicateSession(a);
  assert.equal(store.getState().sessions.find((item) => item.id === duplicate)?.sceneId, 'scene_a');
  assert.equal(store.getState().sessions.find((item) => item.id === b)?.sceneId, undefined);
  assert.equal(store.getState().sessions.find((item) => item.id === b)?.companionId, 'geaux');
  store.getState().patchSession(a, { sceneId: undefined, companionId: 'bella', animationStateId: 'thinking' });
  assert.equal(store.getState().sessions.find((item) => item.id === duplicate)?.sceneId, 'scene_a');
});

test('machine terminal directory is independent of the last session and can be duplicated explicitly',()=>{
  const old=store.getState().createSession({cwd:'/previous/repository'});
  const fresh=store.getState().createSession({cwdMode:'machine',connectionId:'paired-device'});
  const specific=store.getState().createSession({cwdMode:'machine',cwd:'/chosen/folder',connectionId:'paired-device'});
  const duplicate=store.getState().duplicateSession(specific);
  const session=(id:string)=>store.getState().sessions.find(s=>s.id===id);
  assert.equal(session(old)?.cwd,'/previous/repository');
  assert.equal(session(fresh)?.cwd,undefined);
  assert.equal(session(fresh)?.cwdMode,'machine');
  assert.equal(session(duplicate)?.cwd,'/chosen/folder');
  assert.equal(session(duplicate)?.cwdMode,'machine');
});

test("selected runtime provider, location and isolation survive creation and duplication", () => {
  const target = {
    connectionId: "conn_docker",
    instanceId: "tinst_docker",
    lane: "local" as const,
    runtimeProviderId: "docker_engine",
    executionLocation: "local" as const,
    isolationMode: "container" as const,
  };
  const id = store.getState().createSession(target);
  store.getState().patchSession(id, { runtimeTransport: "hosted", runtimeSessionId: "pty_original" });
  const copyId = store.getState().duplicateSession(id);
  const session = (id: string) => store.getState().sessions.find(s => s.id === id)!;
  for (const [key, value] of Object.entries(target)) {
    assert.equal(session(id)[key as keyof typeof target], value, key);
    assert.equal(session(copyId)[key as keyof typeof target], value, key);
  }
  assert.equal(session(copyId).runtimeSessionId, undefined);
  // Duplicating does not borrow the original PTY identity, but retains its explicit route.
  assert.equal(session(copyId).runtimeTransport, "hosted");
});

test("automatic terminal titles remain distinct when each runtime-auto session resolves", () => {
  store.getState().patchSession("term_local_1", { connectionId: "conn_native", runtimeSessionId: "pty_first" });
  const second = store.getState().createSession();
  store.getState().patchSession(second, { connectionId: "conn_native", runtimeSessionId: "pty_second" });
  const third = store.getState().createSession();
  const sessions = store.getState().sessions;
  assert.deepEqual(sessions.map(s => s.title), ["Terminal", "Terminal 2", "Terminal 3"]);
  assert.deepEqual(sessions.map(s => s.ptySlot), [0, 0, 0]);
  assert.deepEqual(sessions.map(s => s.runtimeSessionId), ["pty_first", "pty_second", undefined]);
  assert.equal(new Set(sessions.map(s => s.id)).size, 3);
  assert.equal(store.getState().activeSessionId, third);
});

test("restored duplicate default titles are disambiguated without changing PTY identity or custom names", () => {
  const sessions = [
    {id: "a", title: "Terminal 1"},
    {id: "b", title: "Terminal 1"},
    {id: "c", title: "Terminal 3"},
    {id: "d", title: "Ops"},
  ];
  assert.deepEqual([...terminalSessionDisplayTitles(sessions)], [
    ["a", "Terminal 1"], ["b", "Terminal 2"], ["c", "Terminal 3"], ["d", "Ops"],
  ]);
  assert.equal(sessions[1]?.title, "Terminal 1");
  const initial = store.getState().sessions[0]!;
  store.setState({sessions: sessions.map(s => ({...initial, ...s})), activeSessionId: "b"});
  const created = store.getState().createSession();
  assert.equal(store.getState().sessions.find(s => s.id === created)?.title, "Terminal 4");
});

test("toggling split or tile views preserves daemon-owned sessions and does not create new ones", () => {
  const first = "term_local_1";
  const second = store.getState().createSession({ connectionId: "conn_native", cwd: "/project" });
  store.getState().patchSession(first, { runtimeSessionId: "pty_first", state: "connected" });
  store.getState().patchSession(second, { runtimeSessionId: "pty_second", state: "connected" });
  const sessions = store.getState().sessions;
  store.getState().setSecondarySession(first);
  store.getState().setSplitView(true);
  assert.equal(store.getState().splitView, true);
  store.getState().setGridView(true);
  store.getState().setGridView(false);
  store.getState().setSplitView(false);
  assert.deepEqual(store.getState().sessions, sessions);
  assert.equal(store.getState().activeSessionId, second);
});

test("persisted terminal layout restores its session identities and ratios without claiming live connectivity", async () => {
  const first = "term_local_1";
  store.getState().patchSession(first, { runtimeSessionId: "pty_first", state: "connected" });
  const second = store.getState().createSession({ connectionId: "conn_native", cwd: "/project" });
  store.getState().patchSession(second, { runtimeSessionId: "pty_second", state: "connected", runtimeTransport: "native" });
  store.getState().setGridView(true);
  store.getState().setGridSession(0, first);
  store.getState().setGridColumnFraction(0.62);
  store.getState().setGridFirstRowFraction(0.42);
  const key = "agentsam-terminal-sessions-v1";
  const saved = data.get(key);
  assert.ok(saved);
  const expected = store.getState();
  store.setState({ sessions: [], activeSessionId: "", gridView: false, gridSessionIds: [] });
  data.set(key, saved);
  await store.persist.rehydrate();
  const restored = store.getState();
  assert.equal(restored.activeSessionId, expected.activeSessionId);
  assert.equal(restored.gridView, true);
  assert.deepEqual(restored.gridSessionIds, expected.gridSessionIds);
  assert.equal(restored.gridColumnFraction, 0.62);
  assert.equal(restored.gridFirstRowFraction, 0.42);
  assert.deepEqual(restored.sessions.map(s => [s.id, s.runtimeSessionId, s.state]), [[first, "pty_first", "disconnected"], [second, "pty_second", "disconnected"]]);
  assert.equal(restored.sessions[1].runtimeTransport, "native");
});

test("real shell selection survives new sessions and duplication", () => {
  const id = store.getState().createSession({ shell: "/opt/homebrew/bin/nu", cwd: "/repo", connectionId: "conn_a", lane: "local" });
  const copy = store.getState().duplicateSession(id);
  const session = store.getState().sessions.find(item => item.id === copy);
  assert.equal(session?.shell, "/opt/homebrew/bin/nu");
  assert.equal(session?.cwd, "/repo");
  assert.equal(session?.connectionId, "conn_a");
  assert.equal(session?.runtimeSessionId, undefined);
});
test("saved execution profile is distinct from appearance and default can be overridden", () => {
  const state = store.getState();
  state.saveExecutionProfile({ id: "nu", name: "Nushell", shell: "/opt/homebrew/bin/nu", cwd: "/repo" });
  state.setDefaultExecutionProfile("nu");
  const first = state.createSession();
  assert.equal(store.getState().sessions.find(item => item.id === first)?.shell, "/opt/homebrew/bin/nu");
  const custom = state.createSession({ shell: "/bin/bash", cwd: "/different" });
  assert.equal(store.getState().sessions.find(item => item.id === custom)?.shell, "/bin/bash");
  state.deleteExecutionProfile("nu");
  assert.equal(store.getState().defaultExecutionProfileId, undefined);
  assert.equal(store.getState().sessions.find(item => item.id === first)?.shell, "/opt/homebrew/bin/nu");
});
test("closing the last session creates a fresh viewport identity", () => {
  store.getState().closeSession("term_local_1");
  assert.notEqual(store.getState().activeSessionId, "term_local_1");
  assert.equal(store.getState().sessions.length, 1);
});
