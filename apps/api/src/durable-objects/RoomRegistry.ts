import { DurableObject } from "cloudflare:workers";
import type { Env } from "../types";

interface RegistryEntry {
  roomId: string;
  createdAt: number;
}

const ROOM_ID_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";

function generateShortRoomId(length = 7): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += ROOM_ID_CHARS[bytes[i]! % ROOM_ID_CHARS.length];
  }
  return result;
}

function generateFourDigitPasscode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const num = bytes[0]! % 10000;
  return String(num).padStart(4, "0");
}

export class RoomRegistry extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/allocate") {
      // Try up to 40 times to find a free 4-digit passcode
      for (let attempt = 0; attempt < 40; attempt++) {
        const passcode = generateFourDigitPasscode();
        const existing = await this.ctx.storage.get<RegistryEntry>(
          `pin:${passcode}`
        );
        if (!existing) {
          const roomId = generateShortRoomId(7);
          const entry: RegistryEntry = {
            roomId,
            createdAt: Date.now(),
          };
          await this.ctx.storage.put(`pin:${passcode}`, entry);
          return Response.json({ passcode, roomId });
        }
      }
      return Response.json(
        { error: "Unable to allocate a unique passcode right now" },
        { status: 503 }
      );
    }

    if (request.method === "GET" && url.pathname.startsWith("/lookup/")) {
      const passcode = url.pathname.slice("/lookup/".length);
      if (!/^\d{4}$/.test(passcode)) {
        return Response.json({ error: "Invalid passcode" }, { status: 400 });
      }
      const entry = await this.ctx.storage.get<RegistryEntry>(
        `pin:${passcode}`
      );
      if (!entry) {
        return Response.json({ error: "Room not found" }, { status: 404 });
      }
      return Response.json({ roomId: entry.roomId });
    }

    if (request.method === "DELETE" && url.pathname.startsWith("/release/")) {
      const passcode = url.pathname.slice("/release/".length);
      if (/^\d{4}$/.test(passcode)) {
        await this.ctx.storage.delete(`pin:${passcode}`);
      }
      return Response.json({ ok: true });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }
}

