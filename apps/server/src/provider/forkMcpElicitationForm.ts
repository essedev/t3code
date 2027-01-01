/**
 * MCP elicitation forms the consent card cannot answer, asked as user input questions instead of
 * cancelled. The Claude and Codex adapters call it where upstream gives up on such a request.
 */
import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import type { ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";
import { parseElicitationForm } from "@t3tools/provider-acp/server/elicitationForm";

/** One answer in an elicitation reply, as MCP types form content. */
export type McpElicitationContentValue = string | number | boolean | Array<string>;

/** The questions an MCP form asks and the reply content built from their answers. */
export interface McpElicitationQuestionForm {
  readonly questions: ReadonlyArray<OrchestrationV2UserInputQuestion>;
  /** The form content, or undefined when a required field has no valid answer. */
  readonly content: (
    answers: ProviderUserInputAnswers,
  ) => Record<string, McpElicitationContentValue> | undefined;
}

const BOOLEAN_OPTION_LABELS: Readonly<Record<string, string>> = { true: "Yes", false: "No" };
const BOOLEAN_ANSWER_VALUES: Readonly<Record<string, string>> = { Yes: "true", No: "false" };

function isBooleanQuestion(question: OrchestrationV2UserInputQuestion): boolean {
  return (
    question.options.length === 2 &&
    question.options.every(
      (option) => option.value !== undefined && Object.hasOwn(BOOLEAN_OPTION_LABELS, option.value),
    )
  );
}

/**
 * The request with its form's `default` values dropped, so a default never answers a field the
 * user did not see. Claude's adapter does the same before its approval card fills a form.
 */
export function withoutFormDefaults<Request extends object>(request: Request): Request {
  const schema = "requestedSchema" in request ? request.requestedSchema : undefined;
  if (typeof schema !== "object" || schema === null || !("properties" in schema)) return request;
  const properties = schema.properties;
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) {
    return request;
  }
  return {
    ...request,
    requestedSchema: {
      ...schema,
      properties: Object.fromEntries(
        Object.entries(properties).map(([key, field]) => [
          key,
          typeof field === "object" && field !== null
            ? Object.fromEntries(Object.entries(field).filter(([name]) => name !== "default"))
            : field,
        ]),
      ),
    },
  };
}

/** The form of an MCP elicitation as questions, or undefined when it cannot be asked as one. */
export function mcpElicitationQuestionForm(request: {
  readonly mode?: string | undefined;
  readonly message: string;
  readonly requestedSchema?: unknown;
}): McpElicitationQuestionForm | undefined {
  if (request.mode === "url" || request.requestedSchema === undefined) return undefined;
  const form = parseElicitationForm(request.requestedSchema, request.message);
  if (form === undefined || form.questions.length === 0) return undefined;
  const message = request.message.trim();
  const booleanIds = new Set(
    form.questions.filter(isBooleanQuestion).map((question) => question.id),
  );
  return {
    questions: form.questions.map((question, index) => ({
      ...question,
      // The message says what the server is about to do; a field's description often does not.
      ...(index === 0 && message !== "" && question.question !== message
        ? { question: `${message}\n\n${question.question}` }
        : {}),
      // The thread keeps the answer's value, so a yes/no field answers "Yes" or "No", never a
      // literal; `content` turns it back into the boolean the server asked for.
      ...(booleanIds.has(question.id)
        ? {
            options: question.options.map((option) => {
              const label = BOOLEAN_OPTION_LABELS[option.value ?? ""] ?? option.label;
              return { label, description: label, value: label };
            }),
          }
        : {}),
    })),
    content: (answers) => {
      const content = form.content(
        Object.fromEntries(
          Object.entries(answers).map(([id, answer]) => [
            id,
            booleanIds.has(id) && typeof answer === "string"
              ? (BOOLEAN_ANSWER_VALUES[answer] ?? answer)
              : answer,
          ]),
        ),
      );
      if (content === undefined) return undefined;
      const entries: Array<[string, McpElicitationContentValue]> = [];
      for (const [key, value] of Object.entries(content)) {
        entries.push([key, typeof value === "object" ? [...value] : value]);
      }
      // Own properties for every field, `__proto__` included.
      return Object.fromEntries(entries);
    },
  };
}
