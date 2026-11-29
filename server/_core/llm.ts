import {
  resolveLlmConnection,
  redactLlmError,
  type LlmConnection,
} from "../llm-configuration";

export type Role = "system" | "user" | "assistant" | "tool" | "function";

export type TextContent = {
  type: "text";
  text: string;
};

export type ImageContent = {
  type: "image_url";
  image_url: {
    url: string;
    detail?: "auto" | "low" | "high";
  };
};

export type FileContent = {
  type: "file_url";
  file_url: {
    url: string;
    mime_type?:
      | "audio/mpeg"
      | "audio/wav"
      | "application/pdf"
      | "audio/mp4"
      | "video/mp4";
  };
};

export type MessageContent = string | TextContent | ImageContent | FileContent;

export type Message = {
  role: Role;
  content: MessageContent | MessageContent[];
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  reasoning_content?: string;
};

export type Tool = {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
};

export type ToolChoicePrimitive = "none" | "auto" | "required";
export type ToolChoiceByName = { name: string };
export type ToolChoiceExplicit = {
  type: "function";
  function: {
    name: string;
  };
};

export type ToolChoice =
  | ToolChoicePrimitive
  | ToolChoiceByName
  | ToolChoiceExplicit;

export type InvokeParams = {
  messages: Message[];
  tools?: Tool[];
  toolChoice?: ToolChoice;
  tool_choice?: ToolChoice;
  maxTokens?: number;
  max_tokens?: number;
  outputSchema?: OutputSchema;
  output_schema?: OutputSchema;
  responseFormat?: ResponseFormat;
  response_format?: ResponseFormat;
  model?: string;
  thinking?: Record<string, unknown>;
  reasoning?: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  onRateLimit?: (state: { waiting: true; retryAt: number | null } | { waiting: false }) => Promise<void>;
};

export type ToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type InvokeResult = {
  id: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: Role;
      content: string | Array<TextContent | ImageContent | FileContent>;
      tool_calls?: ToolCall[];
      reasoning_content?: string;
    };
    finish_reason: string | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
};

export type JsonSchema = {
  name: string;
  schema: Record<string, unknown>;
  strict?: boolean;
};

export type OutputSchema = JsonSchema;

export type ResponseFormat =
  | { type: "text" }
  | { type: "json_object" }
  | { type: "json_schema"; json_schema: JsonSchema };

const ensureArray = (
  value: MessageContent | MessageContent[]
): MessageContent[] => (Array.isArray(value) ? value : [value]);

const normalizeContentPart = (
  part: MessageContent
): TextContent | ImageContent | FileContent => {
  if (typeof part === "string") {
    return { type: "text", text: part };
  }

  if (part.type === "text") {
    return part;
  }

  if (part.type === "image_url") {
    return part;
  }

  if (part.type === "file_url") {
    return part;
  }

  throw new Error("Unsupported message content part");
};

const normalizeMessage = (message: Message) => {
  const { role, name, tool_call_id } = message;

  if (role === "assistant" && message.tool_calls?.length) {
    return {
      role,
      content: message.content,
      tool_calls: message.tool_calls,
      ...(message.reasoning_content === undefined ? {} : { reasoning_content: message.reasoning_content }),
    };
  }

  if (role === "tool" || role === "function") {
    const content = ensureArray(message.content)
      .map(part => (typeof part === "string" ? part : JSON.stringify(part)))
      .join("\n");

    return {
      role,
      name,
      tool_call_id,
      content,
    };
  }

  const contentParts = ensureArray(message.content).map(normalizeContentPart);

  // If there's only text content, collapse to a single string for compatibility
  if (contentParts.length === 1 && contentParts[0].type === "text") {
    return {
      role,
      name,
      content: contentParts[0].text,
    };
  }

  return {
    role,
    name,
    content: contentParts,
  };
};

const normalizeToolChoice = (
  toolChoice: ToolChoice | undefined,
  tools: Tool[] | undefined
): "none" | "auto" | ToolChoiceExplicit | undefined => {
  if (!toolChoice) return undefined;

  if (toolChoice === "none" || toolChoice === "auto") {
    return toolChoice;
  }

  if (toolChoice === "required") {
    if (!tools || tools.length === 0) {
      throw new Error(
        "tool_choice 'required' was provided but no tools were configured"
      );
    }

    if (tools.length > 1) {
      throw new Error(
        "tool_choice 'required' needs a single tool or specify the tool name explicitly"
      );
    }

    return {
      type: "function",
      function: { name: tools[0].function.name },
    };
  }

  if ("name" in toolChoice) {
    return {
      type: "function",
      function: { name: toolChoice.name },
    };
  }

  return toolChoice;
};

const normalizeResponseFormat = ({
  responseFormat,
  response_format,
  outputSchema,
  output_schema,
}: {
  responseFormat?: ResponseFormat;
  response_format?: ResponseFormat;
  outputSchema?: OutputSchema;
  output_schema?: OutputSchema;
}):
  | { type: "json_schema"; json_schema: JsonSchema }
  | { type: "text" }
  | { type: "json_object" }
  | undefined => {
  const explicitFormat = responseFormat || response_format;
  if (explicitFormat) {
    if (
      explicitFormat.type === "json_schema" &&
      !explicitFormat.json_schema?.schema
    ) {
      throw new Error(
        "responseFormat json_schema requires a defined schema object"
      );
    }
    return explicitFormat;
  }

  const schema = outputSchema || output_schema;
  if (!schema) return undefined;

  if (!schema.name || !schema.schema) {
    throw new Error("outputSchema requires both name and schema");
  }

  return {
    type: "json_schema",
    json_schema: {
      name: schema.name,
      schema: schema.schema,
      ...(typeof schema.strict === "boolean" ? { strict: schema.strict } : {}),
    },
  };
};

const RETRY_MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 30_000;

type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("LLM request aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("LLM request aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

const parseRetryAfter = (value: string | null): number | undefined => {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
};

export class LlmRateLimitError extends Error {
  constructor(readonly retryAt: number | null) {
    super("LLM request rate limited (HTTP 429)");
  }
}

// Equal-jitter exponential backoff. The cap/2 floor guarantees a minimum
// delay so a misbehaving caller loop slows down instead of hammering the
// upstream while it keeps returning errors.
const computeBackoffDelay = (attempt: number): number => {
  const cap = Math.min(RETRY_BASE_DELAY_MS * 2 ** attempt, RETRY_MAX_DELAY_MS);
  const jittered = cap / 2 + Math.random() * (cap / 2);
  return jittered;
};

// Retry transient failures only; invalid credentials, URLs and request payloads
// must reach the existing redacted error handling without repeating the request.
const isRetryableStatus = (status: number): boolean =>
  status === 408 || status === 409 || status === 429 || status >= 500;

export type LlmHttpAttempt = { attempt: number; httpStatus: number | null; providerRequestId: string | null };
type AttemptObserver = (attempt: LlmHttpAttempt) => void;
const fetchWithBackoff = async (
  url: string,
  init: FetchInit,
  signal?: AbortSignal,
  observe?: AttemptObserver,
  deadline?: number,
  onRateLimit?: InvokeParams["onRateLimit"]
): Promise<Response> => {
  let lastError: unknown;

  for (let attempt = 0; attempt <= RETRY_MAX_RETRIES; attempt++) {
    let received = false;
    try {
      const response = await fetch(url, {
        ...init,
        ...(signal ? { signal } : {}),
      });
      received = true;
      if (observe) {
        const id = response.headers.get("x-request-id") ?? response.headers.get("request-id") ?? "";
        observe({ attempt: attempt + 1, httpStatus: response.status, providerRequestId: /^[a-zA-Z0-9._:/-]{1,160}$/.test(id) ? id : null });
      }
      if (response.ok || !isRetryableStatus(response.status)) {
        return response;
      }

      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
      const delayMs = Math.max(computeBackoffDelay(attempt), retryAfterMs ?? 0);
      const now = Date.now();
      const exhausted = attempt === RETRY_MAX_RETRIES ||
        (deadline === undefined ? delayMs > RETRY_MAX_DELAY_MS : now + delayMs >= deadline);
      if (response.status === 429) {
        const next = now + delayMs;
        const retryAt = Number.isFinite(next) && next <= 8.64e15 && (!exhausted || retryAfterMs !== undefined) ? next : null;
        await onRateLimit?.({ waiting: true, retryAt });
        if (exhausted) {
          await response.body?.cancel().catch(() => {});
          throw new LlmRateLimitError(retryAt);
        }
      } else if (exhausted) return response;
      try {
        await response.body?.cancel();
      } catch {
        // Body already settled; nothing to clean up.
      }
      console.warn(
        `LLM request retry ${attempt + 1}/${RETRY_MAX_RETRIES} after status ${response.status}`
      );
      await sleep(delayMs, signal);
      if (response.status === 429) await onRateLimit?.({ waiting: false });
    } catch (error) {
      if (received) throw error;
      observe?.({ attempt: attempt + 1, httpStatus: null, providerRequestId: null });
      lastError = error;
      if (signal?.aborted) throw error;
      if (attempt === RETRY_MAX_RETRIES) throw error;
      console.warn(
        `LLM request retry ${attempt + 1}/${RETRY_MAX_RETRIES} after network error`
      );
      await sleep(computeBackoffDelay(attempt), signal);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("LLM request failed after exhausting retries");
};

export async function invokeLLM(
  params: InvokeParams,
  savedConnection?: LlmConnection,
  observe?: AttemptObserver
): Promise<InvokeResult> {
  const connection = savedConnection ?? (await resolveLlmConnection());

  const {
    messages,
    tools,
    toolChoice,
    tool_choice,
    outputSchema,
    output_schema,
    responseFormat,
    response_format,
    model,
    thinking,
    reasoning,
    timeoutMs,
    signal,
    maxTokens,
    max_tokens,
  } = params;

  const payload: Record<string, unknown> = {
    messages: messages.map(normalizeMessage),
  };

  if (model || connection.defaultModel) {
    payload.model = model || connection.defaultModel;
  }

  if (tools && tools.length > 0) {
    payload.tools = tools;
  }

  const normalizedToolChoice = normalizeToolChoice(
    toolChoice || tool_choice,
    tools
  );
  if (normalizedToolChoice) {
    payload.tool_choice = normalizedToolChoice;
  }

  const resolvedMaxTokens = max_tokens ?? maxTokens;
  if (typeof resolvedMaxTokens === "number") {
    payload.max_tokens = resolvedMaxTokens;
  }

  if (thinking) {
    payload.thinking = thinking;
  }
  if (reasoning) {
    payload.reasoning = reasoning;
  }

  const normalizedResponseFormat = normalizeResponseFormat({
    responseFormat,
    response_format,
    outputSchema,
    output_schema,
  });

  if (normalizedResponseFormat) {
    payload.response_format = normalizedResponseFormat;
  }

  const controller = new AbortController();
  const timeout =
    Number.isFinite(timeoutMs) && Number(timeoutMs) > 0
      ? setTimeout(
          () => controller.abort(),
          Math.min(Number(timeoutMs), 120_000)
        )
      : undefined;
  const abortFromCaller = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", abortFromCaller, { once: true });
  }
  if (controller.signal.aborted) {
    if (timeout) clearTimeout(timeout);
    throw new Error("LLM request aborted");
  }
  let response: Response;
  try {
    response = await fetchWithBackoff(
      `${connection.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${connection.apiKey}`,
        },
        body: JSON.stringify(payload),
      },
      controller.signal, observe, timeout ? Date.now() + Math.min(Number(timeoutMs), 120_000) : undefined, params.onRateLimit
    );
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `LLM invoke failed: ${response.status} ${response.statusText} – ${redactLlmError(new Error(errorText), connection.apiKey)}`
      );
    }

    return (await response.json()) as InvokeResult;
  } finally {
    if (timeout) clearTimeout(timeout);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

export type ModelInfo = {
  id: string;
  object: string;
  created: number;
  owned_by: string;
};

export type ModelsResponse = {
  object: string;
  data: ModelInfo[];
};

export async function listLLMModels(
  savedConnection?: LlmConnection,
  onRateLimit?: InvokeParams["onRateLimit"]
): Promise<ModelsResponse> {
  const connection = savedConnection ?? (await resolveLlmConnection());
  const url = `${connection.baseUrl}/models`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  let response: Response;
  try {
    response = await fetchWithBackoff(
      url,
      {
        headers: { authorization: `Bearer ${connection.apiKey}` },
      },
      controller.signal, undefined, Date.now() + 15_000, onRateLimit
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `List LLM models failed: ${response.status} ${response.statusText} – ${redactLlmError(new Error(errorText), connection.apiKey)}`
      );
    }

    const catalog = (await response.json()) as ModelsResponse;
    if (
      !Array.isArray(catalog.data) ||
      catalog.data.some(item => !item || typeof item.id !== "string")
    )
      throw new Error("模型目录格式无效，请核对 OpenAI 兼容接口地址。");
    return catalog;
  } finally {
    clearTimeout(timeout);
  }
}
