import { DurableObject } from "cloudflare:workers";
import type {
  ChatMessage,
  ClientWsEvent,
  Env,
  ImageMeta,
  Participant,
  PublicParticipant,
  ReceiptUpdate,
  ReplyPreview,
  RoomMeta,
  ServerWsEvent,
} from "../types";

const INACTIVITY_TTL_MS = 60 * 60 * 1000; // 1 hour
const REFRESH_GRACE_MS = 30 * 1000; // 30 seconds
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const CHUNK_SIZE = 96 * 1024; // 96 KB per DO KV value
const MAX_MESSAGES = 500;

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

function randomToken(bytesLength = 24): string {
  const bytes = new Uint8Array(bytesLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const HAPPY_NAMES = [
  "Sunny Meadow",
  "Golden Hour",
  "Starlight",
  "Ocean Breeze",
  "Cherry Blossom",
  "Morning Dew",
  "Luna Spark",
  "Honeycomb",
  "Coral Reef",
  "Mint Leaf",
  "Aurora",
  "Cloud Nine",
  "Velvet Sky",
  "Warm Cocoa",
  "Wildflower",
  "Peony",
];

const AVATAR_PALETTE = [
  "#10b981", // emerald
  "#6366f1", // indigo
  "#f59e0b", // amber
  "#ec4899", // pink
  "#0ea5e9", // sky
  "#8b5cf6", // violet
  "#f43f5e", // rose
  "#14b8a6", // teal
];

const AVATAR_ICONS = [
  "sun",
  "sparkles",
  "star",
  "moon",
  "cloud",
  "heart",
  "leaf",
  "flower",
  "smile",
  "coffee",
  "feather",
  "flame",
];

function randomIndex(max: number): number {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return bytes[0]! % max;
}

function pickIdentity(
  rawNickname: unknown,
  existing: Record<string, Participant>
): { name: string; avatarColor: string; avatarIcon: string } {
  const usedNames = new Set(Object.values(existing).map((p) => p.name));
  const usedColors = new Set(
    Object.values(existing).map((p) => p.avatarColor)
  );
  const usedIcons = new Set(Object.values(existing).map((p) => p.avatarIcon));

  const availableNames = HAPPY_NAMES.filter((n) => !usedNames.has(n));
  const fallbackName =
    availableNames.length > 0
      ? availableNames[randomIndex(availableNames.length)]!
      : `${HAPPY_NAMES[randomIndex(HAPPY_NAMES.length)]!} ${Object.keys(existing).length + 1}`;

  let name = fallbackName;
  if (typeof rawNickname === "string") {
    const trimmed = rawNickname.trim().replace(/\s+/g, " ").slice(0, 24);
    if (trimmed.length > 0) name = trimmed;
  }

  const availableColors = AVATAR_PALETTE.filter((c) => !usedColors.has(c));
  const avatarColor =
    availableColors.length > 0
      ? availableColors[randomIndex(availableColors.length)]!
      : AVATAR_PALETTE[randomIndex(AVATAR_PALETTE.length)]!;

  const availableIcons = AVATAR_ICONS.filter((i) => !usedIcons.has(i));
  const avatarIcon =
    availableIcons.length > 0
      ? availableIcons[randomIndex(availableIcons.length)]!
      : AVATAR_ICONS[randomIndex(AVATAR_ICONS.length)]!;

  return { name, avatarColor, avatarIcon };
}

function toPublicParticipants(
  participants: Record<string, Participant>
): PublicParticipant[] {
  return Object.values(participants)
    .sort((a, b) => a.joinedAt - b.joinedAt)
    .map((p) => ({
      id: p.id,
      name: p.name,
      avatarColor: p.avatarColor,
      avatarIcon: p.avatarIcon,
      online: p.online,
      joinedAt: p.joinedAt,
    }));
}

function buildReplyPreview(
  messages: ChatMessage[],
  replyToId?: string
): ReplyPreview | undefined {
  if (!replyToId) return undefined;
  const target = messages.find((m) => m.id === replyToId);
  if (!target || target.type === "system") return undefined;
  return {
    id: target.id,
    senderName: target.senderName,
    type: target.type,
    text: target.text ? target.text.slice(0, 120) : undefined,
  };
}

export class ChatRoom extends DurableObject<Env> {
  private async touchActivity(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + INACTIVITY_TTL_MS);
  }

  private async getMeta(): Promise<RoomMeta | null> {
    return (await this.ctx.storage.get<RoomMeta>("meta")) ?? null;
  }

  private async getParticipants(): Promise<Record<string, Participant>> {
    return (
      (await this.ctx.storage.get<Record<string, Participant>>(
        "participants"
      )) ?? {}
    );
  }

  private async getMessages(): Promise<ChatMessage[]> {
    return (await this.ctx.storage.get<ChatMessage[]>("messages")) ?? [];
  }

  private async appendMessage(msg: ChatMessage): Promise<void> {
    const messages = await this.getMessages();
    messages.push(msg);
    if (messages.length > MAX_MESSAGES) {
      messages.splice(0, messages.length - MAX_MESSAGES);
    }
    await this.ctx.storage.put("messages", messages);
  }

  private async markMessagesForParticipant(
    participantId: string,
    markRead: boolean,
    targetMessageId?: string
  ): Promise<void> {
    const messages = await this.getMessages();
    const updates: ReceiptUpdate[] = [];
    let changed = false;

    for (const msg of messages) {
      if (msg.type === "system" || msg.senderId === participantId) continue;
      if (targetMessageId && msg.id !== targetMessageId) continue;

      const deliveredTo = msg.deliveredTo ?? [msg.senderId];
      const readBy = msg.readBy ?? [msg.senderId];
      let msgChanged = false;

      if (!deliveredTo.includes(participantId)) {
        deliveredTo.push(participantId);
        msgChanged = true;
      }
      if (markRead && !readBy.includes(participantId)) {
        readBy.push(participantId);
        msgChanged = true;
      }

      if (msgChanged) {
        msg.deliveredTo = deliveredTo;
        msg.readBy = readBy;
        changed = true;
        updates.push({
          messageId: msg.id,
          deliveredTo: [...deliveredTo],
          readBy: [...readBy],
        });
      }
    }

    if (changed) {
      await this.ctx.storage.put("messages", messages);
      this.broadcast({ type: "receipts", updates });
    }
  }

  private broadcast(event: ServerWsEvent, excludeParticipantId?: string): void {
    const payload = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      const tags = this.ctx.getTags(ws);
      const pid = tags[0];
      if (excludeParticipantId && pid === excludeParticipantId) {
        continue;
      }
      try {
        ws.send(payload);
      } catch {
        // Ignore broken sockets; close handler will clean up
      }
    }
  }

  private findParticipantByToken(
    participants: Record<string, Participant>,
    token: string | null
  ): Participant | null {
    if (!token) return null;
    for (const p of Object.values(participants)) {
      if (p.token === token) return p;
    }
    return null;
  }

  private async releasePasscode(passcode: string): Promise<void> {
    try {
      const id = this.env.ROOM_REGISTRY.idFromName("global");
      const stub = this.env.ROOM_REGISTRY.get(id);
      await stub.fetch(`https://registry/release/${passcode}`, {
        method: "DELETE",
      });
    } catch {
      // Best-effort cleanup
    }
  }

  private async destroyRoom(
    endedBy: string,
    reason: "ended_by_user" | "inactivity"
  ): Promise<void> {
    const meta = await this.getMeta();
    this.broadcast({
      type: "session_ended",
      endedBy,
      reason,
    });

    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, reason);
      } catch {
        // Ignore
      }
    }

    if (meta?.passcode) {
      await this.releasePasscode(meta.passcode);
    }

    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async alarm(): Promise<void> {
    const meta = await this.getMeta();
    if (!meta || meta.ended) return;
    await this.destroyRoom("System", "inactivity");
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // 1. Initialize a newly created room
    if (request.method === "POST" && url.pathname === "/init") {
      const existing = await this.getMeta();
      if (existing && !existing.ended) {
        return Response.json(
          { error: "Room already initialized" },
          { status: 409 }
        );
      }

      const body = (await request.json()) as {
        roomId: string;
        passcode: string;
        maxParticipants: number;
        nickname?: string;
      };

      const maxParticipants = Math.max(
        2,
        Math.min(50, Math.floor(Number(body.maxParticipants) || 2))
      );

      const meta: RoomMeta = {
        roomId: body.roomId,
        passcode: body.passcode,
        maxParticipants,
        createdAt: Date.now(),
        ended: false,
      };

      const identity = pickIdentity(body.nickname, {});
      const participant: Participant = {
        id: crypto.randomUUID().slice(0, 8),
        name: identity.name,
        avatarColor: identity.avatarColor,
        avatarIcon: identity.avatarIcon,
        token: randomToken(),
        online: false,
        joinedAt: Date.now(),
        lastSeen: Date.now(),
      };

      const participants: Record<string, Participant> = {
        [participant.id]: participant,
      };

      const systemMsg: ChatMessage = {
        id: crypto.randomUUID(),
        type: "system",
        senderId: "system",
        senderName: "System",
        text: `${participant.name} started the chat`,
        createdAt: Date.now(),
      };

      await this.ctx.storage.put("meta", meta);
      await this.ctx.storage.put("participants", participants);
      await this.ctx.storage.put("messages", [systemMsg]);
      await this.touchActivity();

      return Response.json({
        roomId: meta.roomId,
        passcode: meta.passcode,
        maxParticipants: meta.maxParticipants,
        participant: {
          id: participant.id,
          name: participant.name,
          token: participant.token,
        },
      });
    }

    const meta = await this.getMeta();
    if (!meta || meta.ended) {
      return Response.json(
        { error: "Session not found or has ended" },
        { status: 404 }
      );
    }

    // 2. Join room with 4-digit passcode (or reconnect with existing token)
    if (request.method === "POST" && url.pathname === "/join") {
      const body = (await request.json()) as {
        passcode?: string;
        nickname?: string;
        token?: string;
      };

      const participants = await this.getParticipants();

      // Reconnect with existing valid token
      if (body.token) {
        const existing = this.findParticipantByToken(participants, body.token);
        if (existing) {
          existing.lastSeen = Date.now();
          await this.ctx.storage.put("participants", participants);
          await this.touchActivity();
          return Response.json({
            roomId: meta.roomId,
            maxParticipants: meta.maxParticipants,
            participant: {
              id: existing.id,
              name: existing.name,
              token: existing.token,
            },
          });
        }
      }

      if (body.passcode !== meta.passcode) {
        return Response.json(
          { error: "Incorrect 4-digit passcode" },
          { status: 403 }
        );
      }

      const currentList = Object.values(participants);
      if (currentList.length >= meta.maxParticipants) {
        // Check if any offline participant has exceeded the refresh grace period
        const now = Date.now();
        const staleOffline = currentList
          .filter((p) => !p.online && now - p.lastSeen > REFRESH_GRACE_MS)
          .sort((a, b) => a.lastSeen - b.lastSeen);

        if (staleOffline.length === 0) {
          return Response.json(
            {
              error: `Room is full (${meta.maxParticipants}/${meta.maxParticipants} participants)`,
            },
            { status: 409 }
          );
        }

        const evicted = staleOffline[0]!;
        delete participants[evicted.id];
      }

      const identity = pickIdentity(body.nickname, participants);
      const participant: Participant = {
        id: crypto.randomUUID().slice(0, 8),
        name: identity.name,
        avatarColor: identity.avatarColor,
        avatarIcon: identity.avatarIcon,
        token: randomToken(),
        online: false,
        joinedAt: Date.now(),
        lastSeen: Date.now(),
      };

      participants[participant.id] = participant;
      await this.ctx.storage.put("participants", participants);

      const systemMsg: ChatMessage = {
        id: crypto.randomUUID(),
        type: "system",
        senderId: "system",
        senderName: "System",
        text: `${participant.name} joined the chat`,
        createdAt: Date.now(),
      };
      await this.appendMessage(systemMsg);
      await this.touchActivity();

      this.broadcast({ type: "message", message: systemMsg });
      this.broadcast({
        type: "presence",
        participants: toPublicParticipants(participants),
      });

      return Response.json({
        roomId: meta.roomId,
        maxParticipants: meta.maxParticipants,
        participant: {
          id: participant.id,
          name: participant.name,
          token: participant.token,
        },
      });
    }

    // Auth check for remaining routes
    const token =
      url.searchParams.get("token") ??
      request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
      null;
    const participants = await this.getParticipants();
    const me = this.findParticipantByToken(participants, token);

    if (!me) {
      return Response.json(
        { error: "Passcode required to access this room" },
        { status: 401 }
      );
    }

    // 3. Get room state & chat history
    if (request.method === "GET" && url.pathname === "/state") {
      const messages = await this.getMessages();
      return Response.json({
        roomId: meta.roomId,
        passcode: meta.passcode,
        maxParticipants: meta.maxParticipants,
        me: { id: me.id, name: me.name },
        participants: toPublicParticipants(participants),
        messages,
      });
    }

    // 4. Upload an image
    if (request.method === "POST" && url.pathname === "/images") {
      const formData = await request.formData();
      const file = formData.get("file");
      const rawReplyToId = formData.get("replyToId");
      const replyToId =
        typeof rawReplyToId === "string" && rawReplyToId.trim()
          ? rawReplyToId.trim()
          : undefined;

      if (!(file instanceof File)) {
        return Response.json({ error: "Missing image file" }, { status: 400 });
      }
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        return Response.json(
          { error: "Only PNG, JPEG, WebP, and GIF images are allowed" },
          { status: 400 }
        );
      }
      if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
        return Response.json(
          { error: "Image must be under 5 MB" },
          { status: 400 }
        );
      }

      const buffer = new Uint8Array(await file.arrayBuffer());
      const imageId = crypto.randomUUID().slice(0, 12);
      const chunkCount = Math.ceil(buffer.byteLength / CHUNK_SIZE);

      const writes: Promise<void>[] = [];
      for (let i = 0; i < chunkCount; i++) {
        const start = i * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE, buffer.byteLength);
        writes.push(
          this.ctx.storage.put(`img:${imageId}:${i}`, buffer.slice(start, end))
        );
      }

      const imageMeta: ImageMeta = {
        id: imageId,
        contentType: file.type,
        name: file.name || "image",
        size: buffer.byteLength,
        chunkCount,
      };
      writes.push(this.ctx.storage.put(`imgmeta:${imageId}`, imageMeta));
      await Promise.all(writes);

      const existingMessages = await this.getMessages();
      const msg: ChatMessage = {
        id: crypto.randomUUID(),
        type: "image",
        senderId: me.id,
        senderName: me.name,
        imageId,
        imageName: imageMeta.name,
        imageSize: imageMeta.size,
        replyTo: buildReplyPreview(existingMessages, replyToId),
        deliveredTo: [me.id],
        readBy: [me.id],
        createdAt: Date.now(),
      };

      await this.appendMessage(msg);
      await this.touchActivity();
      this.broadcast({ type: "message", message: msg });

      return Response.json({ message: msg });
    }

    // 5. Serve an ephemeral image
    if (request.method === "GET" && url.pathname.startsWith("/images/")) {
      const imageId = url.pathname.slice("/images/".length);
      const imageMeta = await this.ctx.storage.get<ImageMeta>(
        `imgmeta:${imageId}`
      );
      if (!imageMeta) {
        return Response.json({ error: "Image not found" }, { status: 404 });
      }

      const chunks = await Promise.all(
        Array.from({ length: imageMeta.chunkCount }, (_, i) =>
          this.ctx.storage.get<Uint8Array>(`img:${imageId}:${i}`)
        )
      );

      const combined = new Uint8Array(imageMeta.size);
      let offset = 0;
      for (const chunk of chunks) {
        if (!chunk) {
          return Response.json({ error: "Image corrupted" }, { status: 404 });
        }
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }

      return new Response(combined, {
        headers: {
          "Content-Type": imageMeta.contentType,
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      });
    }

    // 6. End session (anyone can end it)
    if (request.method === "POST" && url.pathname === "/end") {
      await this.destroyRoom(me.name, "ended_by_user");
      return Response.json({ ok: true });
    }

    // 7. WebSocket upgrade
    if (
      request.method === "GET" &&
      url.pathname === "/ws" &&
      request.headers.get("upgrade")?.toLowerCase() === "websocket"
    ) {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

      this.ctx.acceptWebSocket(server, [me.id]);

      me.online = true;
      me.lastSeen = Date.now();
      await this.ctx.storage.put("participants", participants);
      await this.touchActivity();

      this.broadcast({
        type: "presence",
        participants: toPublicParticipants(participants),
      });

      await this.markMessagesForParticipant(me.id, false);

      return new Response(null, {
        status: 101,
        webSocket: client,
      });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }

  async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer
  ): Promise<void> {
    if (typeof message !== "string") return;

    const tags = this.ctx.getTags(ws);
    const participantId = tags[0];
    if (!participantId) return;

    const meta = await this.getMeta();
    if (!meta || meta.ended) return;

    const participants = await this.getParticipants();
    const sender = participants[participantId];
    if (!sender) return;

    let parsed: ClientWsEvent;
    try {
      parsed = JSON.parse(message) as ClientWsEvent;
    } catch {
      return;
    }

    if (parsed.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" } satisfies ServerWsEvent));
      return;
    }

    if (parsed.type === "presence") {
      const nextOnline = Boolean(parsed.online);
      if (sender.online !== nextOnline) {
        sender.online = nextOnline;
        sender.lastSeen = Date.now();
        await this.ctx.storage.put("participants", participants);
        if (!nextOnline) {
          this.broadcast(
            {
              type: "typing",
              participantId: sender.id,
              name: sender.name,
              isTyping: false,
            },
            sender.id
          );
        }
        this.broadcast({
          type: "presence",
          participants: toPublicParticipants(participants),
        });
      }
      if (nextOnline) {
        await this.markMessagesForParticipant(sender.id, true);
      }
      return;
    }

    if (parsed.type === "ack") {
      await this.markMessagesForParticipant(
        sender.id,
        parsed.status === "read",
        parsed.messageId
      );
      return;
    }

    if (parsed.type === "ack_all_read") {
      await this.markMessagesForParticipant(sender.id, true);
      return;
    }

    if (parsed.type === "typing") {
      await this.touchActivity();
      this.broadcast(
        {
          type: "typing",
          participantId: sender.id,
          name: sender.name,
          isTyping: Boolean(parsed.isTyping),
        },
        sender.id
      );
      return;
    }

    if (parsed.type === "chat") {
      const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
      if (!text || text.length > 4000) return;

      const existingMessages = await this.getMessages();
      const msg: ChatMessage = {
        id: crypto.randomUUID(),
        type: "text",
        senderId: sender.id,
        senderName: sender.name,
        text,
        replyTo: buildReplyPreview(existingMessages, parsed.replyToId),
        deliveredTo: [sender.id],
        readBy: [sender.id],
        createdAt: Date.now(),
      };

      await this.appendMessage(msg);
      await this.touchActivity();
      this.broadcast({ type: "message", message: msg });
      this.broadcast(
        {
          type: "typing",
          participantId: sender.id,
          name: sender.name,
          isTyping: false,
        },
        sender.id
      );
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const tags = this.ctx.getTags(ws);
    const participantId = tags[0];
    if (!participantId) return;

    // Check if this participant still has another open socket
    const remainingSockets = this.ctx
      .getWebSockets(participantId)
      .filter((s) => s !== ws);
    if (remainingSockets.length > 0) return;

    const meta = await this.getMeta();
    if (!meta || meta.ended) return;

    const participants = await this.getParticipants();
    const p = participants[participantId];
    if (!p) return;

    p.online = false;
    p.lastSeen = Date.now();
    await this.ctx.storage.put("participants", participants);

    this.broadcast({
      type: "typing",
      participantId: p.id,
      name: p.name,
      isTyping: false,
    });
    this.broadcast({
      type: "presence",
      participants: toPublicParticipants(participants),
    });
  }
}

