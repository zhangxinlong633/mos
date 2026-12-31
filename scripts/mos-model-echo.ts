/**
 * 内置零依赖 OpenAI 兼容轻量推理服务（用于无 GPU / 冒烟验证 / CI 联调）。
 * 用法：bun scripts/mos-model-echo.ts --port 18100 --model smoke-echo
 */
function arg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

const port = Number(arg("--port", "18100")) || 18100;
const modelName = arg("--model", "smoke-echo");
const host = arg("--host", "127.0.0.1");

const server = Bun.serve({
  hostname: host,
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/health") {
      return Response.json({ status: "ok", model: modelName, pid: process.pid });
    }
    if (url.pathname === "/v1/models" && req.method === "GET") {
      return Response.json({
        object: "list",
        data: [{ id: modelName, object: "model", created: Math.floor(Date.now() / 1000), owned_by: "mos-builtin" }],
      });
    }
    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      const body = await req.json() as {
        model?: string;
        stream?: boolean;
        messages?: { role?: string; content?: string }[];
      };
      const last = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
      const reply = `[mos:${modelName}@${port}] 收到：${last}`;
      const id = `chatcmpl-${Date.now().toString(36)}`;
      const created = Math.floor(Date.now() / 1000);

      if (body.stream) {
        const chunks = [
          { id, object: "chat.completion.chunk", created, model: body.model || modelName, choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: null }] },
          { id, object: "chat.completion.chunk", created, model: body.model || modelName, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        ];
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            for (const c of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
        });
      }

      return Response.json({
        id,
        object: "chat.completion",
        created,
        model: body.model || modelName,
        choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
        usage: { prompt_tokens: Math.max(1, last.length), completion_tokens: reply.length, total_tokens: Math.max(1, last.length) + reply.length },
      });
    }
    return Response.json({ error: { message: "Not Found", type: "invalid_request_error" } }, { status: 404 });
  },
});

console.log(`mos-model-echo listening on http://${host}:${server.port} model=${modelName}`);
process.on("SIGTERM", () => {
  server.stop(true);
  process.exit(0);
});
process.on("SIGINT", () => {
  server.stop(true);
  process.exit(0);
});
