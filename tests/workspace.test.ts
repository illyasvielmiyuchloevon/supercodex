import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chooseNextWork, ensureSupercodexGitignore, loadSnapshotForRun, saveSupervisorSession, saveSupervisorRuntime } from "../src/workspace.js";

test("native status ignores legacy PRD, PLAN and delivery state without deleting them",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await mkdir(join(root,".supercodex"));
  const plan="# PLAN\n- [x] Task 1: old";
  await writeFile(join(root,".supercodex","PLAN.md"),plan);
  await writeFile(join(root,".supercodex","AUTO_DEV_STATE.json"),'{"decision":"DELIVERED"}');
  const snapshot=await loadSnapshotForRun(root);
  assert.equal(snapshot.done,false);
  assert.equal(snapshot.state.mode,"native");
  assert.equal(chooseNextWork(snapshot).source,"native");
  assert.deepEqual(snapshot.planTasks,[]);
  assert.equal(await readFile(join(root,".supercodex","PLAN.md"),"utf8"),plan);
});
test("native goal state is run scoped",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await saveSupervisorSession(root,{thread_id:"a",goal_status:"complete"},"a");
  await saveSupervisorSession(root,{thread_id:"b",goal_status:"paused"},"b");
  assert.equal((await loadSnapshotForRun(root,"a")).done,true);
  assert.equal((await loadSnapshotForRun(root,"b")).done,false);
  await saveSupervisorRuntime(root,{status:"running",thread_id:"c",goal_status:"active"},"b");
  assert.equal((await loadSnapshotForRun(root,"b")).supervisorSession.thread_id,"c");
});
test("runtime gitignore is idempotent",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await writeFile(join(root,".gitignore"),"node_modules/\n");
  assert.equal(await ensureSupercodexGitignore(root),true);
  assert.equal(await ensureSupercodexGitignore(root),false);
  assert.match(await readFile(join(root,".gitignore"),"utf8"),/^\.supercodex\/$/m);
});
