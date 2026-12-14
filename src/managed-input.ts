export type ManagedPlainTextAction = "initial_message" | "steer";

export function managedPlainTextAction(input: {
  supervisorRunning: boolean;
  activeRunStarted: boolean;
  activeRunIsResume: boolean;
}): ManagedPlainTextAction {
  if (input.supervisorRunning) {
    return "steer";
  }
  if (!input.activeRunStarted && !input.activeRunIsResume) {
    return "initial_message";
  }
  return "steer";
}

