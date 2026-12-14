import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodexAuthManager, parseCodexConfigText, readEffectiveCodexConfig } from "../src/auth.js";
import { parsePermissionSetting } from "../src/settings.js";

test("parseCodexConfigText reads effective top-level model and reasoning", () => {
  const parsed = parseCodexConfigText(
    [
      '# comment',
      'model = "gpt-5.5"',
      'model_reasoning_effort = "xhigh"',
      'approval_policy = "on-request"',
      'sandbox_mode = "workspace-write"',
      "",
      "[profiles.default]",
      'model = "ignored"',
    ].join("\n"),
  );

  assert.equal(parsed.model, "gpt-5.5");
  assert.equal(parsed.reasoningEffort, "xhigh");
  assert.equal(parsed.approvalPolicy, "on-request");
  assert.equal(parsed.sandbox, "workspace-write");
});

test("parsePermissionSetting accepts native Codex CLI permission flags", () => {
  assert.deepEqual(parsePermissionSetting("--sandbox danger-full-access --ask-for-approval never"), {
    sandbox: "danger-full-access",
    approvalPolicy: "never",
  });
  assert.deepEqual(parsePermissionSetting("-s workspace-write -a on-request"), {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
  });
  assert.deepEqual(parsePermissionSetting("--full-auto"), {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
  });
  assert.deepEqual(parsePermissionSetting("--dangerously-bypass-approvals-and-sandbox"), {
    sandbox: "danger-full-access",
    approvalPolicy: "never",
  });
  assert.deepEqual(parsePermissionSetting("-c sandbox_mode=\"read-only\" -c approval_policy=untrusted"), {
    sandbox: "read-only",
    approvalPolicy: "untrusted",
  });
});

test("parsePermissionSetting accepts the three user-facing permission modes", () => {
  assert.deepEqual(parsePermissionSetting("default"), {
    sandbox: null,
    approvalPolicy: null,
  });
  assert.deepEqual(parsePermissionSetting("Default permissions"), {
    sandbox: null,
    approvalPolicy: null,
  });
  assert.deepEqual(parsePermissionSetting("auto-review"), {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
  });
  assert.deepEqual(parsePermissionSetting("Auto review"), {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
  });
  assert.deepEqual(parsePermissionSetting("full-access"), {
    sandbox: "danger-full-access",
    approvalPolicy: "never",
  });
  assert.deepEqual(parsePermissionSetting("Full access"), {
    sandbox: "danger-full-access",
    approvalPolicy: "never",
  });
});


test("registered account capture and switching leave the native Codex config untouched", async () => {
  const dir = await mkdtemp(join(tmpdir(), "supercodex-auth-native-"));
  const codexHome = join(dir, "codex");
  const root = join(dir, "accounts");
  const manager = new CodexAuthManager({ root, codexHome });
  await mkdir(codexHome, { recursive: true });
  await mkdir(root, { recursive: true });
  const nativeConfig = 'model = "native-model"\napproval_policy = "on-request"\nsandbox_mode = "read-only"\n[windows]\nsandbox = "unelevated"\n';
  const obsolete = 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n';
  const configPath = manager.codexConfigPath();
  await writeFile(configPath, nativeConfig);
  await writeFile(join(root, "config.toml"), obsolete);
  const authA = JSON.stringify({ OPENAI_API_KEY: "test-account-a" });
  const authB = JSON.stringify({ OPENAI_API_KEY: "test-account-b" });
  await writeFile(manager.codexAuthPath(), authA);
  await manager.captureCurrent("a");
  await writeFile(manager.codexAuthPath(), authB);
  await manager.captureCurrent("b");
  await manager.useAccount("a");
  assert.equal(await readFile(manager.codexAuthPath(), "utf8"), authA);
  assert.equal(await readFile(configPath, "utf8"), nativeConfig);
  assert.equal(await readFile(join(root, "config.toml"), "utf8"), obsolete);
  await assert.rejects(readFile(join(manager.accountDir("a"), "config.toml")));
  assert.equal((await readEffectiveCodexConfig(manager)).sandbox, "read-only");
  assert.equal((await readEffectiveCodexConfig(manager)).approvalPolicy, "on-request");
});

test("missing native config never falls back to an obsolete supervisor snapshot", async () => {
  const dir = await mkdtemp(join(tmpdir(), "supercodex-auth-legacy-"));
  const manager = new CodexAuthManager({ root: join(dir, "accounts"), codexHome: join(dir, "codex") });
  await mkdir(manager.root, { recursive: true });
  const obsolete = 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n';
  await writeFile(join(manager.root, "config.toml"), obsolete);
  assert.deepEqual(await readEffectiveCodexConfig(manager), {
    model: null, reasoningEffort: null, sandbox: null, approvalPolicy: null, source: "none", path: null,
  });
  await assert.rejects(readFile(manager.codexConfigPath()));
  assert.equal(await readFile(join(manager.root, "config.toml"), "utf8"), obsolete);
});
