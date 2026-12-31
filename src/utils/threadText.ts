import type { ConversationItem } from "../types";

function formatMessage(item: Extract<ConversationItem, { kind: "message" }>) {
  const roleLabel = item.role === "user" ? "User" : "Assistant";
  return `${roleLabel}: ${item.text}`;
}

function formatReasoning(item: Extract<ConversationItem, { kind: "reasoning" }>) {
  const parts = ["Reasoning:"];
  if (item.summary) {
    parts.push(item.summary);
  }
  if (item.content) {
    parts.push(item.content);
  }
  return parts.join("\n");
}

function formatUserInput(item: Extract<ConversationItem, { kind: "userInput" }>) {
  const lines = item.questions.map((entry, index) => {
    const title = entry.question || entry.header || `Question ${index + 1}`;
    const answers =
      entry.answers.length > 0 ? entry.answers.join(" | ") : "No answer provided";
    return `- ${title}: ${answers}`;
  });
  return ["Input answered:", ...lines].join("\n");
}

function formatTool(item: Extract<ConversationItem, { kind: "tool" }>) {
  const parts = [`Tool: ${item.title}`];
  if (item.detail) {
    parts.push(item.detail);
  }
  if (item.status) {
    parts.push(`Status: ${item.status}`);
  }
  if (item.output) {
    parts.push(item.output);
  }
  if (item.changes && item.changes.length > 0) {
    parts.push(
      "Changes:\n" +
        item.changes
          .map((change) => `- ${change.path}${change.kind ? ` (${change.kind})` : ""}`)
          .join("\n"),
    );
  }
  return parts.join("\n");
}

function formatDiff(item: Extract<ConversationItem, { kind: "diff" }>) {
  const header = `Diff: ${item.title}`;
  const status = item.status ? `Status: ${item.status}` : null;
  return [header, status, item.diff].filter(Boolean).join("\n");
}

function formatReview(item: Extract<ConversationItem, { kind: "review" }>) {
  return `Review (${item.state}): ${item.text}`;
}

function formatExplore(item: Extract<ConversationItem, { kind: "explore" }>) {
  const title = item.status === "exploring" ? "Exploring" : "Explored";
  const lines = item.entries.map((entry) => {
    const prefix = entry.kind[0].toUpperCase() + entry.kind.slice(1);
    return `- ${prefix} ${entry.label}${entry.detail ? ` (${entry.detail})` : ""}`;
  });
  return [title, ...lines].join("\n");
}

export function buildThreadTranscript(items: ConversationItem[]) {
  return items
    .map((item) => {
      switch (item.kind) {
        case "message":
          return formatMessage(item);
        case "userInput":
          return formatUserInput(item);
        case "reasoning":
          return formatReasoning(item);
        case "explore":
          return formatExplore(item);
        case "tool":
          return formatTool(item);
        case "diff":
          return formatDiff(item);
        case "review":
          return formatReview(item);
      }
      return "";
    })
    .filter((value) => value.trim().length > 0)
    .join("\n\n");
}

export function buildThreadContext(items: ConversationItem[]) {
  const first = items.find(item => item.kind === "message" && item.role === "user");
  const goal = first?.kind === "message" ? first.text.split("\n\n[Codex Monitor Git panel]")[0] : "";
  const header = goal ? "Original request\n" + goal.slice(0, 1400) + (goal.length > 1400 ? "…" : "") : "";
  const messages: string[] = [];
  let remaining = 7950 - header.length;
  for (let i = items.length - 1; i >= 0 && messages.length < 8 && remaining > 40; i--) {
    const item = items[i];
    if (item === first || (item.kind !== "message" && item.kind !== "userInput")) continue;
    const text = item.kind === "message" ? formatMessage(item).split("\n\n[Codex Monitor Git panel]")[0] : formatUserInput(item);
    const limit = Math.min(2400, remaining);
    const line = text.length > limit ? text.slice(0, limit - 1) + "…" : text;
    messages.unshift(line);
    remaining -= line.length + 2;
  }
  return [header, messages.length && header ? "Recent conversation" : "", ...messages].filter(Boolean).join("\n\n");
}
