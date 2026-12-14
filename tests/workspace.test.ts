import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureSupercodexGitignore, loadNativeSessionState, saveSupervisorSession, saveSupervisorRuntime } from "../src/workspace.js";
import { readSupervisorSettings, patchSupervisorSettings } from "../src/settings.js";

test("native status ignores legacy PRD, PLAN and delivery state without deleting them",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await mkdir(join(root,".supercodex"));
  const plan="# PLAN\n- [x] Task 1: old";
  await writeFile(join(root,".supercodex","PLAN.md"),plan);
  await writeFile(join(root,".supercodex","AUTO_DEV_STATE.json"),'{"decision":"DELIVERED"}');
  const snapshot=await loadNativeSessionState(root);
  assert.equal(snapshot.goalStatus,null);
  assert.equal(snapshot.status,"idle");
  assert.deepEqual(Object.keys(snapshot).sort(),["goalStatus","runtime","session","status"]);
  assert.equal(await readFile(join(root,".supercodex","PLAN.md"),"utf8"),plan);
});
test("native goal state is run scoped",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await saveSupervisorSession(root,{thread_id:"a",goal_status:"complete"},"a");
  await saveSupervisorSession(root,{thread_id:"b",goal_status:"paused"},"b");
  assert.equal((await loadNativeSessionState(root,"a")).goalStatus,"complete");
  assert.equal((await loadNativeSessionState(root,"b")).goalStatus,"paused");
  await saveSupervisorRuntime(root,{status:"running",thread_id:"c",goal_status:"active"},"b");
  assert.equal((await loadNativeSessionState(root,"b")).session.thread_id,"c");
});
test("runtime gitignore is idempotent",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await writeFile(join(root,".gitignore"),"node_modules/\n");
  assert.equal(await ensureSupercodexGitignore(root),true);
  assert.equal(await ensureSupercodexGitignore(root),false);
  assert.match(await readFile(join(root,".gitignore"),"utf8"),/^\.supercodex\/$/m);
});

test("legacy scheduler metadata is excluded from recovered and newly written native records",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-native-state-"));
  const dir=join(root,".supercodex","runtime");
  await mkdir(dir,{recursive:true});
  const old={thread_id:"old",goal_status:"paused",stage_id:"stage-1",task_id:"T1",cycle:8,work_kind:"stage_gate"};
  await writeFile(join(dir,"session.json"),JSON.stringify(old));
  const recovered=await loadNativeSessionState(root);
  assert.equal(recovered.session.thread_id,"old");
  assert.equal(recovered.session.stage_id,undefined);
  assert.equal(recovered.session.task_id,undefined);
  assert.equal(recovered.session.cycle,undefined);
  assert.equal(JSON.parse(await readFile(join(dir,"session.json"),"utf8")).stage_id,"stage-1");
  await saveSupervisorRuntime(root,{thread_id:"old",status:"running",stage_id:"discard",task_id:"discard"});
  assert.equal(JSON.parse(await readFile(join(dir,"runtime.json"),"utf8")).stage_id,undefined);
});


test("native runtime settings never inherit obsolete supervisor settings, including per-run settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "supercodex-old-settings-"));
  for (const runId of ["default", "parallel"]) {
    const oldDir = runId === "default"
      ? join(root, ".supercodex", "supervisor")
      : join(root, ".supercodex", "supervisor", "runs", runId);
    await mkdir(oldDir, { recursive: true });
    const oldPath = join(oldDir, "settings.json");
    const oldConfig = JSON.stringify({ model: "obsolete", sandbox: "danger-full-access", approvalPolicy: "never", pendingAuthName: "old", phase: "delivery" });
    await writeFile(oldPath, oldConfig);
    assert.deepEqual(await readSupervisorSettings(root, runId), {});
    await patchSupervisorSettings(root, { model: "native", sandbox: "read-only" }, runId);
    const current = await readSupervisorSettings(root, runId);
    assert.equal(current.model, "native");
    assert.equal(current.sandbox, "read-only");
    assert.equal(current.approvalPolicy, undefined);
    assert.equal(current.pendingAuthName, undefined);
    assert.equal(await readFile(oldPath, "utf8"), oldConfig);
  }
});
