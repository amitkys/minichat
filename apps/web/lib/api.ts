import type { CreateOrJoinResponse, RoomStateResponse } from "./types";

const RAW_API_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, "") ||
  "http://localhost:8787";

export function getApiUrl(): string {
  return RAW_API_URL;
}

export function getWsUrl(roomId: string, token: string): string {
  const wsBase = RAW_API_URL.replace(/^http/i, "ws");
  return `${wsBase}/api/rooms/${encodeURIComponent(roomId)}/ws?token=${encodeURIComponent(token)}`;
}

export function getImageUrl(
  roomId: string,
  imageId: string,
  token: string
): string {
  return `${RAW_API_URL}/api/rooms/${encodeURIComponent(roomId)}/images/${encodeURIComponent(imageId)}?token=${encodeURIComponent(token)}`;
}

export interface StoredRoomSession {
  token: string;
  participantId: string;
  name: string;
}

const STORAGE_PREFIX = "ephemeral_chat_session_";

export function getStoredSession(roomId: string): StoredRoomSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${roomId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredRoomSession;
    if (parsed?.token && parsed?.participantId) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function saveStoredSession(
  roomId: string,
  session: StoredRoomSession
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      `${STORAGE_PREFIX}${roomId}`,
      JSON.stringify(session)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStoredSession(roomId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${STORAGE_PREFIX}${roomId}`);
  } catch {
    // Ignore
  }
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function createRoom(
  maxParticipants: number,
  nickname?: string
): Promise<CreateOrJoinResponse> {
  const res = await fetch(`${RAW_API_URL}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      maxParticipants,
      nickname: nickname?.trim() || undefined,
    }),
  });
  return parseJsonOrThrow<CreateOrJoinResponse>(res);
}

export async function joinRoomByPasscode(
  passcode: string,
  nickname?: string
): Promise<CreateOrJoinResponse> {
  const res = await fetch(`${RAW_API_URL}/api/rooms/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      passcode,
      nickname: nickname?.trim() || undefined,
    }),
  });
  return parseJsonOrThrow<CreateOrJoinResponse>(res);
}

export async function joinSpecificRoom(
  roomId: string,
  passcode: string,
  nickname?: string
): Promise<CreateOrJoinResponse> {
  const res = await fetch(
    `${RAW_API_URL}/api/rooms/${encodeURIComponent(roomId)}/join`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        passcode,
        nickname: nickname?.trim() || undefined,
      }),
    }
  );
  return parseJsonOrThrow<CreateOrJoinResponse>(res);
}

export async function fetchRoomState(
  roomId: string,
  token: string
): Promise<{ status: number; data?: RoomStateResponse; error?: string }> {
  const res = await fetch(
    `${RAW_API_URL}/api/rooms/${encodeURIComponent(roomId)}/state?token=${encodeURIComponent(token)}`,
    { cache: "no-store" }
  );
  const json = (await res.json().catch(() => ({}))) as {
    error?: string;
  } & RoomStateResponse;
  if (!res.ok) {
    return { status: res.status, error: json.error || "Unable to load room" };
  }
  return { status: res.status, data: json };
}

export async function uploadRoomImage(
  roomId: string,
  token: string,
  file: File,
  replyToId?: string
): Promise<void> {
  const form = new FormData();
  form.append("file", file);
  if (replyToId) {
    form.append("replyToId", replyToId);
  }

  const res = await fetch(
    `${RAW_API_URL}/api/rooms/${encodeURIComponent(roomId)}/images?token=${encodeURIComponent(token)}`,
    {
      method: "POST",
      body: form,
    }
  );
  await parseJsonOrThrow(res);
}

export async function endRoomSession(
  roomId: string,
  token: string
): Promise<void> {
  const res = await fetch(
    `${RAW_API_URL}/api/rooms/${encodeURIComponent(roomId)}/end?token=${encodeURIComponent(token)}`,
    {
      method: "POST",
    }
  );
  await parseJsonOrThrow(res);
}

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Compresses large non-GIF images on the client before uploading so they stay
 * comfortably under the 5 MB ephemeral storage limit.
 */
export async function prepareImageForUpload(file: File): Promise<File> {
  if (file.type === "image/gif" || file.size <= 4 * 1024 * 1024) {
    return file;
  }

  const bitmap = await createImageBitmap(file);
  const maxDim = 1920;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;

  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.85)
  );
  if (!blob || blob.size > MAX_BYTES) {
    return file;
  }

  const baseName = file.name.replace(/\.[^.]+$/, "") || "image";
  return new File([blob], `${baseName}.webp`, { type: "image/webp" });
}

