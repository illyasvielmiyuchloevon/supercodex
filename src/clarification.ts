/** The only SuperCodex-specific workflow: clarify before execution. */
export function clarificationPrompt(request: string): string {
  const objective = request.trim();
  if (!objective) throw new Error("Usage: /clarify <request>");
  return [
    "Help the user clarify the following request, without implementing it or changing files.",
    "Inspect context only when needed. Ask only decision-changing questions, at most 10 in total, using the native request_user_input tool when available.",
    "Do not ask again for information already supplied. If the user cannot answer, document reasonable assumptions.",
    "Return a concise confirmed objective, constraints, assumptions and acceptance criteria. Do not start implementation or a native goal automatically.",
    "The user decides whether to start normal execution or a native /goal afterward.",
    "", "User request:", objective,
  ].join("\n");
}
