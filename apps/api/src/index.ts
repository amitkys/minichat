import { cors } from "@elysiajs/cors";
import { Elysia, t } from "elysia";
import { CloudflareAdapter } from "elysia/adapter/cloudflare-worker";
import { ChatRoom } from "./durable-objects/ChatRoom";
import { RoomRegistry } from "./durable-objects/RoomRegistry";
// some randome code

import type { Env } from "./types";

export { ChatRoom, RoomRegistry };

const requestEnvMap = new WeakMap<Request, Env>();

function getEnv(request: Request): Env {
  const env = requestEnvMap.get(request);
  if (!env) {
    throw new Error("Missing Cloudflare Worker environment");
  }
  return env;
}

function getRegistryStub(env: Env): DurableObjectStub {
  const id = env.ROOM_REGISTRY.idFromName("global");
  return env.ROOM_REGISTRY.get(id);
}

function getRoomStub(env: Env, roomId: string): DurableObjectStub {
  const id = env.CHAT_ROOM.idFromName(roomId);
  return env.CHAT_ROOM.get(id);
}

async function forwardJson(
  stub: DurableObjectStub,
  path: string,
  init: RequestInit,
  set: { status?: number | string }
) {
  const res = await stub.fetch(`https://room${path}`, init);
  set.status = res.status;
  return res.json();
}

const app = new Elysia({
  adapter: CloudflareAdapter,
})
  .use(
    cors({
      origin: "*",
      methods: ["GET", "POST", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    })
  )
  .get("/health", () => ({ ok: true }))
  // Create a new chat room: returns 4-digit passcode + separate short roomId + participant token
  .post(
    "/api/rooms",
    async ({ body, request, set }) => {
      const env = getEnv(request);
      const registry = getRegistryStub(env);

      const allocRes = await registry.fetch("https://registry/allocate", {
        method: "POST",
      });
      if (!allocRes.ok) {
        set.status = allocRes.status;
        return allocRes.json();
      }

      const { passcode, roomId } = (await allocRes.json()) as {
        passcode: string;
        roomId: string;
      };

      const roomStub = getRoomStub(env, roomId);
      const initRes = await roomStub.fetch("https://room/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId,
          passcode,
          maxParticipants: body.maxParticipants,
          nickname: body.nickname,
        }),
      });

      if (!initRes.ok) {
        await registry.fetch(`https://registry/release/${passcode}`, {
          method: "DELETE",
        });
      }

      set.status = initRes.status;
      return initRes.json();
    },
    {
      body: t.Object({
        maxParticipants: t.Number({ minimum: 2, maximum: 50 }),
        nickname: t.Optional(t.String()),
      }),
    }
  )
  // Join a room by 4-digit passcode from home page
  .post(
    "/api/rooms/join",
    async ({ body, request, set }) => {
      const env = getEnv(request);
      if (!/^\d{4}$/.test(body.passcode)) {
        set.status = 400;
        return { error: "Passcode must be 4 digits" };
      }

      const registry = getRegistryStub(env);
      const lookupRes = await registry.fetch(
        `https://registry/lookup/${body.passcode}`
      );
      if (!lookupRes.ok) {
        set.status = 404;
        return { error: "No active chat found for that 4-digit passcode" };
      }

      const { roomId } = (await lookupRes.json()) as { roomId: string };
      const roomStub = getRoomStub(env, roomId);

      return forwardJson(
        roomStub,
        "/join",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            passcode: body.passcode,
            nickname: body.nickname,
            token: body.token,
          }),
        },
        set
      );
    },
    {
      body: t.Object({
        passcode: t.String(),
        nickname: t.Optional(t.String()),
        token: t.Optional(t.String()),
      }),
    }
  )
  // Join or unlock a specific /c/<roomId> URL with its 4-digit passcode
  .post(
    "/api/rooms/:roomId/join",
    async ({ params, body, request, set }) => {
      const env = getEnv(request);
      const roomStub = getRoomStub(env, params.roomId);

      return forwardJson(
        roomStub,
        "/join",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        set
      );
    },
    {
      body: t.Object({
        passcode: t.Optional(t.String()),
        nickname: t.Optional(t.String()),
        token: t.Optional(t.String()),
      }),
    }
  )
  // Get room state & ephemeral history (requires valid participant token)
  .get("/api/rooms/:roomId/state", async ({ params, request, set }) => {
    const env = getEnv(request);
    const url = new URL(request.url);
    const roomStub = getRoomStub(env, params.roomId);

    const headers = new Headers();
    const auth = request.headers.get("authorization");
    if (auth) headers.set("authorization", auth);

    return forwardJson(
      roomStub,
      `/state${url.search}`,
      { method: "GET", headers },
      set
    );
  })
  // Upload ephemeral image (up to 5 MB)
  .post("/api/rooms/:roomId/images", async ({ params, request, set }) => {
    const env = getEnv(request);
    const url = new URL(request.url);
    const roomStub = getRoomStub(env, params.roomId);

    const res = await roomStub.fetch(`https://room/images${url.search}`, {
      method: "POST",
      headers: {
        "Content-Type": request.headers.get("content-type") ?? "",
        ...(request.headers.get("authorization")
          ? { Authorization: request.headers.get("authorization")! }
          : {}),
      },
      body: request.body,
    });
    set.status = res.status;
    return res.json();
  })
  // Serve ephemeral image
  .get("/api/rooms/:roomId/images/:imageId", async ({ params, request }) => {
    const env = getEnv(request);
    const url = new URL(request.url);
    const roomStub = getRoomStub(env, params.roomId);

    const headers = new Headers();
    const auth = request.headers.get("authorization");
    if (auth) headers.set("authorization", auth);

    return roomStub.fetch(
      `https://room/images/${params.imageId}${url.search}`,
      {
        method: "GET",
        headers,
      }
    );
  })
  // End session for all participants & delete all data
  .post("/api/rooms/:roomId/end", async ({ params, request, set }) => {
    const env = getEnv(request);
    const url = new URL(request.url);
    const roomStub = getRoomStub(env, params.roomId);

    const headers = new Headers();
    const auth = request.headers.get("authorization");
    if (auth) headers.set("authorization", auth);

    return forwardJson(
      roomStub,
      `/end${url.search}`,
      { method: "POST", headers },
      set
    );
  })
  .compile();

export default {
  async fetch(
    request: Request,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    // Handle WebSocket upgrade directly through the Room Durable Object
    const wsMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/);
    if (wsMatch) {
      const roomId = wsMatch[1]!;
      const roomStub = getRoomStub(env, roomId);
      const doUrl = new URL(`https://room/ws${url.search}`);
      return roomStub.fetch(
        new Request(doUrl.toString(), {
          method: request.method,
          headers: request.headers,
        })
      );
    }

    requestEnvMap.set(request, env);
    return app.handle(request);
  },
};
