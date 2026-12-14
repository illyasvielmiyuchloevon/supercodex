import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { listJsonFiles, nowIso, readJson, writeJsonAtomic } from "./fs-utils.js";
import { supercodexDataRoot } from "./settings.js";
import { isLiveRuntimeStatus, loadRuntimeRecord } from "./workspace.js";
import type { JsonObject } from "./types.js";

export type InteractionStatus = "handled" | "pending" | "responded";

export interface InteractionChoice extends JsonObject {
  id: string;
  label: string;
  description?: string;
  response: JsonObject;
}

export interface InteractionRecord extends JsonObject {
  id: string;
  requestId: string | number;
  method: string;
  status: InteractionStatus;
  title: string;
  summary: string;
  choices: InteractionChoice[];
  params: JsonObject;
  runId?: string;
  threadId?: string | null;
  turnId?: string | null;
  itemId?: string | null;
  createdAt: string;
  respondedAt: string | null;
  handledAt: string | null;
}

export interface InteractionResponse extends JsonObject {
  id: string;
  requestId: string | number;
  response: JsonObject;
  createdAt: string;
  choiceId?: string | null;
}

const interactionMethods = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "item/tool/requestUserInput",
  "mcpServer/elicitation/request",
  "applyPatchApproval",
  "execCommandApproval",
]);

function isRequestId(value: unknown): value is string | number {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

export function isInteractionRequest(message: JsonObject): boolean {
  return isRequestId(message.id) && typeof message.method === "string" && interactionMethods.has(message.method);
}

/** Cached UI choices must still belong to a supported native request. */
function isInteractionRecord(value: unknown): value is InteractionRecord {
  return isObject(value) && typeof value.id === "string" && isRequestId(value.requestId) &&
    typeof value.method === "string" && interactionMethods.has(value.method) &&
    typeof value.createdAt === "string" && typeof value.title === "string" &&
    typeof value.summary === "string" && isObject(value.params) && Array.isArray(value.choices) &&
    value.choices.every(choice => isObject(choice) && typeof choice.id === "string" &&
      typeof choice.label === "string" && isObject(choice.response));
}

function interactionsRoot(project: string, runId?: string | null): string {
  return join(supercodexDataRoot(project, runId), "interactions");
}

export function pendingInteractionsDir(project: string, runId?: string | null): string {
  return join(interactionsRoot(project, runId), "pending");
}

export function respondedInteractionsDir(project: string, runId?: string | null): string {
  return join(interactionsRoot(project, runId), "responded");
}

export function handledInteractionsDir(project: string, runId?: string | null): string {
  return join(interactionsRoot(project, runId), "handled");
}

// Native request IDs are scoped to a connection. Preserve expired question
// metadata for diagnostics, but never replay a response from a dead connection.
export async function expireInteractionRequests(project: string, runId?: string | null): Promise<void> {
  const pending = pendingInteractionsDir(project, runId);
  const expired = join(interactionsRoot(project, runId), "expired");
  const entries = await listJsonFiles(pending);
  if (entries.length) await mkdir(expired, { recursive: true });
  for (const name of entries) {
    await rename(join(pending, name), join(expired, name)).catch(() => undefined);
  }
  const responses = respondedInteractionsDir(project, runId);
  for (const name of await listJsonFiles(responses)) {
    await rm(join(responses, name), { force: true });
  }
}

export async function captureInteractionRequest(project: string, request: JsonObject, runId?: string | null): Promise<InteractionRecord> {
  if (!isInteractionRequest(request)) {
    throw new Error("Unsupported app-server interaction request.");
  }
  const params = isObject(request.params) ? request.params : {};
  const createdAt = nowIso();
  const record = buildInteractionRecord({
    id: randomUUID(),
    requestId: request.id as string | number,
    method: String(request.method),
    params,
    createdAt,
    runId: runId ?? undefined,
  });
  await writeJsonAtomic(interactionPath(project, record, runId), record);
  return record;
}

export async function readPendingInteractions(project: string, runId?: string | null): Promise<Array<InteractionRecord & { path: string }>> {
  // Requests belong to the native connection. A finished run's files are
  // diagnostics, not actionable approvals (including direct attach and CLI).
  if (!isLiveRuntimeStatus((await loadRuntimeRecord(project, runId)).status)) return [];
  const dir = pendingInteractionsDir(project, runId);
  const result: Array<InteractionRecord & { path: string }> = [];
  for (const entry of await listJsonFiles(dir)) {
    const path = join(dir, entry);
    const data = await readJson<InteractionRecord | null>(path, null);
    if (!isInteractionRecord(data) || data.status !== "pending" || !entry.endsWith("-" + data.id + ".json")) {
      continue;
    }
    result.push({ ...data, path });
  }
  return result;
}

export async function chooseInteraction(
  project: string,
  interactionIdOrChoice: string,
  maybeChoiceId?: string | null,
  runId?: string | null,
): Promise<InteractionResponse> {
  const pending = await readPendingInteractions(project, runId);
  const interaction = maybeChoiceId != null ? pending.find(item => item.id === interactionIdOrChoice) : pending.find(item => item.id === interactionIdOrChoice) ?? pending[0];
  if (!interaction) {
    throw new Error("No pending Codex interaction request.");
  }
  const choiceId = interaction.id === interactionIdOrChoice ? maybeChoiceId : interactionIdOrChoice;
  const selected = findChoice(interaction, choiceId ?? "accept");
  if (!selected || selected.id === "answer") {
    throw new Error("Invalid choice; use a displayed option or /answer.");
  }
  return await writeInteractionResponse(project, interaction, selected.id, selected.response, runId);
}

export async function answerInteraction(project: string, answer: string, interactionId?: string | null, runId?: string | null): Promise<InteractionResponse> {
  const pending = await readPendingInteractions(project, runId);
  const interaction = (interactionId ? pending.find((item) => item.id === interactionId) : pending[0]) ?? null;
  if (!interaction) {
    throw new Error("No pending Codex interaction request.");
  }
  const response = buildFreeformResponse(interaction, answer);
  return await writeInteractionResponse(project, interaction, "answer", response, runId);
}

export async function readInteractionResponses(project: string, runId?: string | null): Promise<Array<InteractionResponse & { path: string }>> {
  const dir = respondedInteractionsDir(project, runId);
  const result: Array<InteractionResponse & { path: string }> = [];
  for (const entry of await listJsonFiles(dir)) {
    const path = join(dir, entry);
    const data = await readJson<InteractionResponse | null>(path, null);
    if (!data || typeof data.id !== "string" || !entry.endsWith("-" + data.id + ".json") ||
        !isRequestId(data.requestId) || !isObject(data.response) || typeof data.createdAt !== "string") {
      continue;
    }
    result.push({ ...data, path });
  }
  return result;
}

export async function markInteractionHandled(project: string, response: InteractionResponse & { path?: string }, runId?: string | null): Promise<void> {
  const responsePath = response.path ?? join(respondedInteractionsDir(project, runId), `${response.id}.json`);
  const pending = await findInteractionRecord(project, response.id, runId);
  if (pending) {
    const handled: InteractionRecord = {
      ...pending,
      status: "handled",
      handledAt: nowIso(),
    };
    delete (handled as InteractionRecord & { path?: string }).path;
    await writeJsonAtomic(join(handledInteractionsDir(project, runId), `${handled.createdAt.replace(/[:.]/g, "-")}-${handled.id}.json`), handled);
    await rename(pending.path, `${pending.path}.handled.tmp`).catch(() => undefined);
    await rm(`${pending.path}.handled.tmp`, { force: true }).catch(() => undefined);
  }
  await rm(responsePath, { force: true }).catch(() => undefined);
}

export function summarizeInteraction(record: InteractionRecord): string {
  return `${record.title}: ${record.summary}`;
}

function buildInteractionRecord(input: {
  id: string;
  requestId: string | number;
  method: string;
  params: JsonObject;
  createdAt: string;
  runId?: string;
}): InteractionRecord {
  const base = {
    id: input.id,
    requestId: input.requestId,
    method: input.method,
    status: "pending" as const,
    params: input.params,
    runId: input.runId,
    threadId: stringOrNull(input.params.threadId),
    turnId: stringOrNull(input.params.turnId),
    itemId: stringOrNull(input.params.itemId),
    createdAt: input.createdAt,
    respondedAt: null,
    handledAt: null,
  };
  switch (input.method) {
    case "item/commandExecution/requestApproval":
      return {
        ...base,
        title: "Command Approval",
        summary: commandSummary(input.params),
        choices: commandApprovalChoices(input.params),
      };
    case "item/fileChange/requestApproval":
      return {
        ...base,
        title: "File Change Approval",
        summary: String(input.params.reason ?? input.params.grantRoot ?? "Codex requests file write approval."),
        choices: ["accept", "acceptForSession", "decline", "cancel"].map((decision) => ({
          id: normalizeChoiceId(decision),
          label: decision,
          response: { decision },
        })),
      };
    case "item/permissions/requestApproval":
      return {
        ...base,
        title: "Permission Request",
        summary: String(input.params.reason ?? `Codex requests additional permissions in ${String(input.params.cwd ?? "current workspace")}.`),
        choices: permissionChoices(input.params),
      };
    case "item/tool/requestUserInput":
      return {
        ...base,
        title: "User Input Request",
        summary: toolInputSummary(input.params),
        choices: toolInputChoices(input.params),
      };
    case "mcpServer/elicitation/request":
      return {
        ...base,
        title: "MCP Elicitation",
        summary: String(input.params.message ?? `${String(input.params.serverName ?? "MCP server")} requests input.`),
        choices: [
          { id: "accept", label: "accept", description: "Accept with empty content or use /answer for form content.", response: { action: "accept", content: null, _meta: null } },
          { id: "decline", label: "decline", response: { action: "decline", content: null, _meta: null } },
          { id: "cancel", label: "cancel", response: { action: "cancel", content: null, _meta: null } },
        ],
      };
    case "applyPatchApproval":
    case "execCommandApproval":
      return {
        ...base,
        title: input.method === "applyPatchApproval" ? "Apply Patch Approval" : "Exec Command Approval",
        summary: String(input.params.command ?? input.params.reason ?? "Codex requests legacy approval."),
        choices: [
          { id: "accept", label: "approved", response: { decision: "approved" } },
          { id: "accept-session", label: "approved_for_session", response: { decision: "approved_for_session" } },
          { id: "decline", label: "denied", response: { decision: "denied" } },
          { id: "cancel", label: "abort", response: { decision: "abort" } },
        ],
      };
    default:
      return {
        ...base,
        title: "Codex Interaction",
        summary: input.method,
        choices: [{ id: "cancel", label: "cancel", response: { action: "cancel" } }],
      };
  }
}

function commandApprovalChoices(params: JsonObject): InteractionChoice[] {
  const available = Array.isArray(params.availableDecisions) && params.availableDecisions.length > 0
    ? params.availableDecisions
    : ["accept", "acceptForSession", "decline", "cancel"];
  return available.map((decision) => {
    const id = normalizeChoiceId(typeof decision === "string" ? decision : Object.keys(decision as JsonObject)[0] ?? "decision");
    return {
      id,
      label: typeof decision === "string" ? decision : id,
      response: { decision },
    };
  });
}

function permissionChoices(params: JsonObject): InteractionChoice[] {
  const requested = isObject(params.permissions) ? params.permissions : {};
  const granted = {
    network: requested.network ?? undefined,
    fileSystem: requested.fileSystem ?? undefined,
  };
  return [
    {
      id: "accept",
      label: "accept for this turn",
      response: { permissions: granted, scope: "turn" },
    },
    {
      id: "accept-session",
      label: "accept for session",
      response: { permissions: granted, scope: "session" },
    },
    {
      id: "decline",
      label: "decline",
      response: { permissions: {}, scope: "turn", strictAutoReview: true },
    },
  ];
}

function toolInputChoices(params: JsonObject): InteractionChoice[] {
  const questions = Array.isArray(params.questions) ? params.questions.filter(isObject) : [];
  if (questions.length !== 1) {
    return [];
  }
  const question = questions[0]!;
  const questionId = typeof question.id === "string" ? question.id : "answer";
  const options = Array.isArray(question.options) ? question.options.filter(isObject) : [];
  if (options.length === 0) {
    return [];
  }
  return options.map((option, index) => {
    const label = typeof option.label === "string" ? option.label : `option-${index + 1}`;
    return {
      id: slug(label) || `option-${index + 1}`,
      label,
      description: typeof option.description === "string" ? option.description : undefined,
      response: { answers: { [questionId]: { answers: [label] } } },
    };
  });
}

function buildFreeformResponse(interaction: InteractionRecord, answer: string): JsonObject {
  if (interaction.method === "item/tool/requestUserInput") {
    const questions = Array.isArray(interaction.params.questions) ? interaction.params.questions.filter(isObject) : [];
    if (!questions.length) throw new Error("No questions in this Codex request.");
    const parsed = parseJsonObject(answer);
    const supplied = parsed && isObject(parsed.answers) ? parsed.answers : parsed;
    if (questions.length > 1 && !supplied) {
      throw new Error('Answer every question using JSON, e.g. {"question-id":"answer"}.');
    }
    const entries = questions.map((question) => {
      if (typeof question.id !== "string") throw new Error("Question has no ID.");
      const id = question.id;
      const options = Array.isArray(question.options) ? question.options.filter(isObject) : [];
      const raw = supplied && Object.prototype.hasOwnProperty.call(supplied, id) ? supplied[id] : questions.length === 1 && !supplied ? answer : undefined;
      const values = isObject(raw) ? raw.answers : raw;
      let answers = Array.isArray(values) ? values : typeof values === "string" ? [values] : [];
      if (!supplied && answers.length === 1 && typeof answers[0] === "string" && /^\d+$/.test(answers[0])) {
        const option = options[Number(answers[0]) - 1];
        if (option && typeof option.label === "string") answers = [option.label];
      }
      if (!answers.length || answers.some(v => typeof v !== "string" || !v.trim())) throw new Error("Missing or invalid answer for " + id);
      if (options.length && question.isOther !== true && answers.some(v => !options.some(option => option.label === v))) {
        throw new Error("Select a listed option for " + id);
      }
      return [id, { answers }] as const;
    });
    return { answers: Object.fromEntries(entries) };
  }
  if (interaction.method === "mcpServer/elicitation/request") {
    const parsed = parseJsonObject(answer);
    return { action: "accept", content: parsed ?? { value: answer }, _meta: null };
  }
  throw new Error("This request requires a displayed approval or permission choice.");
}

async function writeInteractionResponse(
  project: string,
  interaction: InteractionRecord & { path?: string },
  choiceId: string,
  response: JsonObject,
  runId?: string | null,
): Promise<InteractionResponse> {
  const payload: InteractionResponse = {
    id: interaction.id,
    requestId: interaction.requestId,
    choiceId,
    response,
    createdAt: nowIso(),
  };
  await writeJsonAtomic(join(respondedInteractionsDir(project, runId), `${interaction.createdAt.replace(/[:.]/g, "-")}-${interaction.id}.json`), payload);
  if (interaction.path) {
    const responded = { ...interaction, status: "responded", respondedAt: payload.createdAt } as InteractionRecord;
    delete (responded as InteractionRecord & { path?: string }).path;
    await writeJsonAtomic(interaction.path, responded);
  }
  return payload;
}

function interactionPath(project: string, interaction: InteractionRecord, runId?: string | null): string {
  return join(pendingInteractionsDir(project, runId), `${interaction.createdAt.replace(/[:.]/g, "-")}-${interaction.id}.json`);
}

function findChoice(interaction: InteractionRecord, choiceId: string): InteractionChoice | null {
  const normalized = normalizeChoiceId(choiceId);
  return interaction.choices.find((choice) => choice.id === normalized || normalizeChoiceId(choice.label) === normalized) ?? null;
}

async function findInteractionRecord(project: string, id: string, runId?: string | null): Promise<(InteractionRecord & { path: string }) | null> {
  const dir = pendingInteractionsDir(project, runId);
  for (const entry of await listJsonFiles(dir)) {
    if (!entry.endsWith("-" + id + ".json")) continue;
    const path = join(dir, entry);
    const data = await readJson<InteractionRecord | null>(path, null);
    if (isInteractionRecord(data) && data.id === id) {
      return { ...data, path };
    }
  }
  return null;
}

function commandSummary(params: JsonObject): string {
  const command = typeof params.command === "string" && params.command.trim() ? params.command.trim() : null;
  const reason = typeof params.reason === "string" && params.reason.trim() ? params.reason.trim() : null;
  const cwd = typeof params.cwd === "string" ? ` cwd=${params.cwd}` : "";
  return `${command ?? reason ?? "Codex requests command execution approval."}${cwd}`;
}

function toolInputSummary(params: JsonObject): string {
  const questions = Array.isArray(params.questions) ? params.questions.filter(isObject) : [];
  if (questions.length === 0) {
    return "Codex requests user input.";
  }
  return questions.map((question, index) => {
    const options = Array.isArray(question.options) ? question.options.filter(isObject) : [];
    const heading = String(index + 1) + ". [" + String(question.id ?? "") + "] " + String(question.question ?? question.header ?? "question");
    const choices = options.map((option, i) => "   " + (i + 1) + ". " + String(option.label ?? "") + (option.description ? " — " + String(option.description) : ""));
    return [heading, ...choices, ...(question.isSecret === true ? ["   Sensitive answer: input is not masked in this frontend."] : [])].join("\n");
  }).join("\n") + (questions.length === 1 ? "\nType your answer or a listed option number." : '\nAnswer all questions as JSON: {"question-id":"answer", ...}');
}

function normalizeChoiceId(value: string): string {
  if (value === "acceptForSession" || value === "approved_for_session") {
    return "accept-session";
  }
  return slug(value);
}

function slug(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "");
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseJsonObject(value: string): JsonObject | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
