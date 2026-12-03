"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import {
  createRoom,
  joinRoomByPasscode,
  saveStoredSession,
} from "@/lib/api";

export default function HomePage() {
  const router = useRouter();
  const [busy, setBusy] = useState<"create" | "join" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleStartNewChat() {
    setError(null);
    const input = window.prompt(
      "How many people can join this chat? (2 or more)",
      "2"
    );
    if (input === null) return;

    const count = Math.floor(Number(input.trim()));
    if (!Number.isFinite(count) || count < 2 || count > 50) {
      setError("Please enter a number between 2 and 50.");
      return;
    }

    setBusy("create");
    try {
      const res = await createRoom(count);
      saveStoredSession(res.roomId, {
        token: res.participant.token,
        participantId: res.participant.id,
        name: res.participant.name,
      });
      router.push(`/c/${res.roomId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start chat");
      setBusy(null);
    }
  }

  async function handleJoinChat() {
    setError(null);
    const input = window.prompt("Enter the 4-digit passcode:");
    if (input === null) return;

    const pin = input.replace(/\D/g, "").slice(0, 4);
    if (pin.length !== 4) {
      setError("Passcode must be 4 digits.");
      return;
    }

    setBusy("join");
    try {
      const res = await joinRoomByPasscode(pin);
      saveStoredSession(res.roomId, {
        token: res.participant.token,
        participantId: res.participant.id,
        name: res.participant.name,
      });
      router.push(`/c/${res.roomId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join chat");
      setBusy(null);
    }
  }

  return (
    <main className="flex-1 flex flex-col items-center justify-center px-6">
      <div className="w-full max-w-xs flex flex-col items-center gap-4">
        <button
          type="button"
          disabled={busy !== null}
          onClick={handleStartNewChat}
          className="w-full rounded-2xl bg-[#00a884] px-6 py-3.5 text-sm font-medium text-[#0b141a] transition hover:bg-[#06cf9c] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
        >
          {busy === "create" ? "Starting..." : "Start New Chat"}
        </button>

        <button
          type="button"
          disabled={busy !== null}
          onClick={handleJoinChat}
          className="w-full rounded-2xl border border-[#2a3942] bg-[#202c33] px-6 py-3.5 text-sm font-medium text-[#e9edef] transition hover:bg-[#2a3942] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
        >
          {busy === "join" ? "Joining..." : "Join Chat"}
        </button>

        {error && (
          <p className="text-center text-xs text-rose-400 pt-1">{error}</p>
        )}
      </div>
    </main>
  );
}
