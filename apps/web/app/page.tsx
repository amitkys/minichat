"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Loader2, X } from "lucide-react";
import {
  createRoom,
  joinRoomByPasscode,
  saveStoredSession,
} from "@/lib/api";

export default function HomePage() {
  const router = useRouter();
  const [busy, setBusy] = useState<"create" | "join" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Minimal numeric keypad modal for Join Chat
  const [showJoinModal, setShowJoinModal] = useState(false);
  const [joinPin, setJoinPin] = useState("");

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

  function openJoinModal() {
    setError(null);
    setJoinPin("");
    setShowJoinModal(true);
  }

  async function handleJoinSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const pin = joinPin.replace(/\D/g, "").slice(0, 4);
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
          className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-[#00a884] px-6 py-3.5 text-sm font-medium text-[#0b141a] transition hover:bg-[#06cf9c] active:scale-[0.99] disabled:opacity-60 cursor-pointer"
        >
          {busy === "create" && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy === "create" ? "Starting..." : "Start New Chat"}
        </button>

        <button
          type="button"
          disabled={busy !== null}
          onClick={openJoinModal}
          className="w-full inline-flex items-center justify-center gap-2 rounded-2xl border border-[#2a3942] bg-[#202c33] px-6 py-3.5 text-sm font-medium text-[#e9edef] transition hover:bg-[#2a3942] active:scale-[0.99] disabled:opacity-60 cursor-pointer"
        >
          {busy === "join" && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy === "join" ? "Joining..." : "Join Chat"}
        </button>

        {error && !showJoinModal && (
          <p className="text-center text-xs text-rose-400 pt-1">{error}</p>
        )}
      </div>

      {showJoinModal && (
        <div
          onClick={() => {
            if (busy !== "join") setShowJoinModal(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs rounded-2xl border border-[#2a3942] bg-[#202c33] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-medium text-[#e9edef]">
                Enter 4-digit passcode
              </h2>
              <button
                type="button"
                disabled={busy === "join"}
                onClick={() => setShowJoinModal(false)}
                aria-label="Close"
                className="text-[#8696a0] hover:text-[#e9edef] disabled:opacity-40 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleJoinSubmit} className="space-y-4">
              <input
                type="tel"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                maxLength={4}
                autoFocus
                disabled={busy === "join"}
                value={joinPin}
                onChange={(e) =>
                  setJoinPin(e.target.value.replace(/\D/g, "").slice(0, 4))
                }
                placeholder="• • • •"
                className="w-full rounded-xl border border-[#2a3942] bg-[#111b21] px-4 py-3 text-center text-2xl tracking-[0.5em] text-[#e9edef] placeholder:text-[#8696a0]/50 placeholder:tracking-[0.35em] focus:border-[#00a884] focus:outline-none disabled:opacity-60"
              />

              {error && (
                <p className="text-center text-xs text-rose-400">{error}</p>
              )}

              <button
                type="submit"
                disabled={busy === "join" || joinPin.length !== 4}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#00a884] px-4 py-2.5 text-sm font-medium text-[#0b141a] transition hover:bg-[#06cf9c] disabled:opacity-50 cursor-pointer"
              >
                {busy === "join" && (
                  <Loader2 className="h-4 w-4 animate-spin" />
                )}
                {busy === "join" ? "Joining..." : "Join"}
              </button>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}
