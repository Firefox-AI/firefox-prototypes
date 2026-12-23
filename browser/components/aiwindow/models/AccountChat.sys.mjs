/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { JsonSchema } from "resource://gre/modules/JsonSchema.sys.mjs";
import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  maxTokens: { pref: "browser.smartwindow.accounts.maxTokens" },
});

/**
 * @param {object[]} messages - Chat Completions history.
 * @param {object[]} tools - Functions offered for this turn.
 * @returns {object} Responses API request fields.
 */
function responsesInput(messages, tools) {
  const input = messages.flatMap(
    ({ role, content, tool_calls, tool_call_id }) => {
      if (role === "tool") {
        return [
          {
            type: "function_call_output",
            call_id: tool_call_id,
            output: content,
          },
        ];
      }
      if (tool_calls) {
        return tool_calls.map(call => ({
          type: "function_call",
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        }));
      }
      return [{ role, content }];
    }
  );
  return {
    input,
    store: false,
    tools: tools.map(tool => ({
      type: "function",
      ...tool.function,
      strict: false,
    })),
  };
}

/**
 * @param {object[]} history - Chat Completions history.
 * @param {object[]} tools - Functions offered for this turn.
 * @returns {object} Messages API request fields.
 */
function claudeInput(history, tools) {
  const system = [];
  const messages = [];
  for (const { role, content, tool_calls, tool_call_id } of history) {
    if (role === "system") {
      system.push(content);
    } else if (role === "tool") {
      messages.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: tool_call_id, content }],
      });
    } else if (tool_calls) {
      messages.push({
        role,
        content: tool_calls.map(call => ({
          type: "tool_use",
          id: call.id,
          name: call.function.name,
          input: JSON.parse(call.function.arguments || "{}"),
        })),
      });
    } else {
      messages.push({ role, content });
    }
  }
  return {
    system: system.join("\n\n"),
    messages,
    max_tokens: lazy.maxTokens,
    tools: tools.map(({ function: { name, description, parameters } }) => ({
      name,
      description,
      input_schema: parameters,
    })),
  };
}

/**
 * @param {ReadableStream} body - UTF-8 server-sent events.
 * @yields {object} Complete provider events.
 */
async function* events(body) {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const lines = buffer.slice(0, boundary.index).split(/\r?\n/);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const data = lines
        .filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trimStart())
        .join("\n");
      if (data && data !== "[DONE]") {
        yield JSON.parse(data);
      }
    }
    if (buffer.length > 8 * 1024 * 1024) {
      throw new Error("Oversized chat event");
    }
  }
  throw new Error("Incomplete chat response");
}

const CALL_SCHEMA = {
  type: "object",
  required: ["id", "name", "args"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 256 },
    name: { type: "string", minLength: 1 },
    args: { type: "string" },
  },
};

/**
 * @param {object[]} calls - Completed tool requests.
 * @param {object[]} tools - Tools allowed for this request.
 * @param {number} count - Number of output tokens.
 * @returns {object} Final chunk for Conversation.receiveResponse.
 */
function finish(calls, tools, count) {
  const ids = new Set();
  const toolCalls = calls.map(call => {
    if (
      !JsonSchema.validate(call, CALL_SCHEMA).valid ||
      ids.has(call.id) ||
      !tools.some(tool => tool.function.name === call.name)
    ) {
      throw new Error("Invalid chat tool call");
    }
    ids.add(call.id);
    return {
      type: "function",
      id: call.id,
      function: { name: call.name, arguments: call.args || "{}" },
    };
  });
  return {
    toolCalls,
    finishReason: toolCalls.length ? "tool_calls" : "stop",
    usage: { completion_tokens: count },
  };
}

/**
 * @param {object} opts - Conversation.runWithGenerator options.
 * @param {object} account - Selected provider, model and authenticated transport.
 * @yields {object} Smart Window chat chunks.
 */
export async function* streamAccountChat(opts, account) {
  const { args, inferenceParams } = opts;
  const tools =
    inferenceParams?.tool_choice === "none" ? [] : (opts.tools ?? []);
  const openAI = account.provider === "openai";
  const fields = openAI
    ? responsesInput(args, tools)
    : claudeInput(args, tools);
  const response = await account.request(openAI ? "responses" : "messages", {
    model: account.model,
    stream: true,
    ...fields,
  });
  const calls = new Map();
  let outputTokens;
  let stopReason;
  for await (const event of events(response.body)) {
    if (event.type === "error") {
      throw new Error("Account stream failed");
    }
    if (openAI) {
      switch (event.type) {
        case "response.output_text.delta":
        case "response.refusal.delta":
          if (typeof event.delta === "string") {
            yield { text: event.delta };
          }
          break;
        case "response.failed":
        case "response.incomplete":
          throw new Error("ChatGPT response failed");
        case "response.completed": {
          const requests = event.response.output
            .filter(item => item.type === "function_call")
            .map(item => ({
              id: item.call_id,
              name: item.name,
              args: item.arguments,
            }));
          yield finish(requests, tools, event.response.usage?.output_tokens);
          return;
        }
      }
    } else {
      switch (event.type) {
        case "content_block_start": {
          const block = event.content_block;
          if (block.type === "tool_use") {
            calls.set(event.index, {
              id: block.id,
              name: block.name,
              args: "",
            });
          }
          break;
        }
        case "content_block_delta":
          if (
            event.delta.type === "text_delta" &&
            typeof event.delta.text === "string"
          ) {
            yield { text: event.delta.text };
          } else if (event.delta.type === "input_json_delta") {
            calls.get(event.index).args += event.delta.partial_json;
          }
          break;
        case "message_delta":
          stopReason = event.delta.stop_reason;
          outputTokens = event.usage?.output_tokens;
          break;
        case "message_stop":
          if (!["tool_use", "end_turn", "stop_sequence"].includes(stopReason)) {
            throw new Error("Claude response incomplete");
          }
          yield finish([...calls.values()], tools, outputTokens);
          return;
      }
    }
  }
}
