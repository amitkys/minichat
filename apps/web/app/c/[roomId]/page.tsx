"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type TouchEvent,
} from "react";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  Download,
  ImagePlus,
  KeyRound,
  Loader2,
  Power,
  Reply,
  Send,
  X,
} from "lucide-react";
import { ParticipantAvatar } from "@/components/ParticipantAvatar";
import {
  clearStoredSession,
  endRoomSession,
  fetchRoomState,
  getImageUrl,
  getStoredSession,
  getWsUrl,
  joinSpecificRoom,
  prepareImageForUpload,
  saveStoredSession,
  uploadRoomImage,
} from "@/lib/api";
import type {
  ChatMessage,
  PublicParticipant,
  ServerWsEvent,
} from "@/lib/types";

type ViewPhase = "loading" | "passcode_gate" | "active" | "ended";

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface SwipeableRowProps {
  onSwipeReply: () => void;
  children: ReactNode;
}

function SwipeableRow({ onSwipeReply, children }: SwipeableRowProps) {
  const [offsetX, setOffsetX] = useState(0);
  const startRef = useRef<{ x: number; y: number; active: boolean } | null>(
    null
  );
  const triggeredRef = useRef(false);

  function handleTouchStart(e: TouchEvent<HTMLDivElement>) {
    const t = e.touches[0];
    if (!t) return;
    triggeredRef.current = false;
    startRef.current = { x: t.clientX, y: t.clientY, active: false };
  }

  function handleTouchMove(e: TouchEvent<HTMLDivElement>) {
    const start = startRef.current;
    const t = e.touches[0];
    if (!start || !t) return;

    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (!start.active) {
      if (dx > 10 && dx > Math.abs(dy) * 1.2) {
        start.active = true;
      } else if (Math.abs(dy) > 12) {
        startRef.current = null;
        return;
      }
    }

    if (start.active && dx > 0) {
      const clamped = Math.min(64, dx * 0.7);
      setOffsetX(clamped);
      if (clamped >= 42 && !triggeredRef.current) {
        triggeredRef.current = true;
      }
    }
  }

  function handleTouchEnd() {
    if (triggeredRef.current) {
      onSwipeReply();
    }
    startRef.current = null;
    triggeredRef.current = false;
    setOffsetX(0);
  }

  return (
    <div
      className="relative flex items-center"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      {offsetX > 6 && (
        <div
          style={{ opacity: Math.min(1, offsetX / 42) }}
          className="absolute left-1 flex h-7 w-7 items-center justify-center rounded-full bg-zinc-800 text-emerald-400 pointer-events-none"
        >
          <Reply className="h-3.5 w-3.5" />
        </div>
      )}
      <div
        style={{
          transform: offsetX ? `translateX(${offsetX}px)` : undefined,
          transition: offsetX ? "none" : "transform 180ms ease-out",
        }}
        className="w-full"
      >
        {children}
      </div>
    </div>
  );
}

function ChatRoomContent() {
  const params = useParams<{ roomId: string }>();
  const router = useRouter();
  const roomId = params.roomId;

  const [phase, setPhase] = useState<ViewPhase>("loading");
  const [endedInfo, setEndedInfo] = useState<{
    title: string;
    subtitle: string;
  }>({
    title: "Session ended",
    subtitle: "This chat and all its history have been permanently deleted.",
  });

  // Auth / session state
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ id: string; name: string } | null>(null);
  const [passcode, setPasscode] = useState<string>("");
  const [maxParticipants, setMaxParticipants] = useState<number>(2);

  // Passcode gate state
  const [gatePin, setGatePin] = useState("");
  const [gateError, setGateError] = useState<string | null>(null);
  const [gateLoading, setGateLoading] = useState(false);

  // Live room state
  const [participants, setParticipants] = useState<PublicParticipant[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [typingIds, setTypingIds] = useState<Record<string, boolean>>({});
  const [wsConnected, setWsConnected] = useState(false);

  // Composer & reply state
  const [draft, setDraft] = useState("");
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // UI modals / feedback
  const [copiedPin, setCopiedPin] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  const [endingSession, setEndingSession] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{
    url: string;
    name: string;
  } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSentRef = useRef<number>(0);
  const meRef = useRef<{ id: string; name: string } | null>(null);
  const notificationsEnabledRef = useRef(false);

  useEffect(() => {
    meRef.current = me;
  }, [me]);

  useEffect(() => {
    notificationsEnabledRef.current = notificationsEnabled;
  }, [notificationsEnabled]);

  useEffect(() => {
    let active = true;
    async function syncNotificationPref() {
      await Promise.resolve();
      if (!active || typeof window === "undefined") return;
      const saved = window.localStorage.getItem("hush_notifications_enabled");
      if (
        saved === "true" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        setNotificationsEnabled(true);
      }
    }
    void syncNotificationPref();
    return () => {
      active = false;
    };
  }, []);

  const loadRoom = useCallback(
    async (activeToken: string) => {
      const res = await fetchRoomState(roomId, activeToken);
      if (res.status === 401) {
        clearStoredSession(roomId);
        setToken(null);
        setPhase("passcode_gate");
        return;
      }
      if (res.status === 404 || !res.data) {
        clearStoredSession(roomId);
        setToken(null);
        setEndedInfo({
          title: "Session not found or ended",
          subtitle:
            "This room no longer exists and all messages have been deleted.",
        });
        setPhase("ended");
        return;
      }

      setToken(activeToken);
      setMe(res.data.me);
      setPasscode(res.data.passcode);
      setMaxParticipants(res.data.maxParticipants);
      setParticipants(res.data.participants);
      setMessages(res.data.messages);
      setPhase("active");
    },
    [roomId]
  );

  // Initial load from stored browser session
  useEffect(() => {
    let active = true;
    async function init() {
      const stored = getStoredSession(roomId);
      if (!stored) {
        await Promise.resolve();
        if (active) setPhase("passcode_gate");
        return;
      }
      if (active) {
        await loadRoom(stored.token);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [roomId, loadRoom]);

  // WebSocket lifecycle when active
  useEffect(() => {
    if (phase !== "active" || !token) return;

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;

    function connect() {
      if (cancelled || !token) return;
      const ws = new WebSocket(getWsUrl(roomId, token));
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        attempt = 0;
        setWsConnected(true);
        const isActiveOnScreen =
          typeof document !== "undefined" &&
          !document.hidden &&
          document.hasFocus();
        ws.send(
          JSON.stringify({ type: "presence", online: isActiveOnScreen })
        );
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 25000);
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        let parsed: ServerWsEvent;
        try {
          parsed = JSON.parse(event.data as string) as ServerWsEvent;
        } catch {
          return;
        }

        if (parsed.type === "message") {
          setMessages((prev) => {
            if (prev.some((m) => m.id === parsed.message.id)) return prev;
            return [...prev, parsed.message];
          });

          const msg = parsed.message;
          if (msg.type !== "system" && msg.senderId !== meRef.current?.id) {
            const isActiveOnScreen =
              typeof document !== "undefined" &&
              !document.hidden &&
              document.hasFocus();

            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: "ack",
                  messageId: msg.id,
                  status: isActiveOnScreen ? "read" : "delivered",
                })
              );
            }

            if (
              !isActiveOnScreen &&
              notificationsEnabledRef.current &&
              typeof Notification !== "undefined" &&
              Notification.permission === "granted"
            ) {
              const notif = new Notification("Hush", {
                body: `${msg.senderName} has something to listen`,
                tag: `hush-${roomId}`,
              });
              notif.onclick = () => {
                window.focus();
                notif.close();
              };
            }
          }
        } else if (parsed.type === "receipts") {
          const updateMap = new Map(
            parsed.updates.map((u) => [u.messageId, u])
          );
          setMessages((prev) =>
            prev.map((m) => {
              const upd = updateMap.get(m.id);
              if (!upd) return m;
              return {
                ...m,
                deliveredTo: upd.deliveredTo,
                readBy: upd.readBy,
              };
            })
          );
        } else if (parsed.type === "presence") {
          setParticipants(parsed.participants);
        } else if (parsed.type === "typing") {
          setTypingIds((prev) => {
            const next = { ...prev };
            if (parsed.isTyping) {
              next[parsed.participantId] = true;
            } else {
              delete next[parsed.participantId];
            }
            return next;
          });
        } else if (parsed.type === "session_ended") {
          cancelled = true;
          clearStoredSession(roomId);
          setWsConnected(false);
          setEndedInfo({
            title:
              parsed.reason === "inactivity"
                ? "Session expired due to inactivity"
                : `Session ended by ${parsed.endedBy}`,
            subtitle:
              "All chat history and shared images have been permanently deleted.",
          });
          setPhase("ended");
        }
      };

      ws.onclose = () => {
        if (pingTimer) clearInterval(pingTimer);
        setWsConnected(false);
        if (cancelled) return;
        const delay = Math.min(8000, 800 * Math.pow(1.6, attempt));
        attempt += 1;
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();

    function sendScreenPresence(online: boolean) {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: "presence", online }));
      if (online) {
        ws.send(JSON.stringify({ type: "ack_all_read" }));
      } else {
        ws.send(JSON.stringify({ type: "typing", isTyping: false }));
      }
    }

    function handleVisibilityOrFocus() {
      const active = !document.hidden && document.hasFocus();
      sendScreenPresence(active);
    }

    function handleBlur() {
      sendScreenPresence(false);
    }

    function handleTouchOrPointerActive() {
      if (!document.hidden) {
        sendScreenPresence(true);
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    window.addEventListener("focus", handleVisibilityOrFocus);
    window.addEventListener("blur", handleBlur);
    document.addEventListener("pointerdown", handleTouchOrPointerActive, {
      passive: true,
    });
    document.addEventListener("touchstart", handleTouchOrPointerActive, {
      passive: true,
    });

    return () => {
      cancelled = true;
      document.removeEventListener(
        "visibilitychange",
        handleVisibilityOrFocus
      );
      window.removeEventListener("focus", handleVisibilityOrFocus);
      window.removeEventListener("blur", handleBlur);
      document.removeEventListener(
        "pointerdown",
        handleTouchOrPointerActive
      );
      document.removeEventListener("touchstart", handleTouchOrPointerActive);
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [phase, token, roomId]);

  const participantMap = useMemo(() => {
    const map: Record<string, PublicParticipant> = {};
    for (const p of participants) {
      map[p.id] = p;
    }
    return map;
  }, [participants]);

  const typingParticipants = useMemo(() => {
    return Object.keys(typingIds)
      .filter((id) => typingIds[id] && id !== me?.id)
      .map((id) => participantMap[id])
      .filter((p): p is PublicParticipant => Boolean(p));
  }, [typingIds, participantMap, me?.id]);

  const unreadCount = useMemo(() => {
    if (!me) return 0;
    let count = 0;
    for (const msg of messages) {
      if (
        msg.type !== "system" &&
        msg.senderId !== me.id &&
        !msg.readBy?.includes(me.id)
      ) {
        count += 1;
      }
    }
    return count;
  }, [messages, me]);

  useEffect(() => {
    if (phase === "active" && unreadCount > 0) {
      document.title = `(${unreadCount}) Hush`;
    } else {
      document.title = "Hush";
    }
    return () => {
      document.title = "Hush";
    };
  }, [phase, unreadCount]);

  // Auto-scroll to latest message or typing bubble
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, typingParticipants.length]);

  // Close lightbox on Escape
  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setLightboxImage(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxImage]);

  async function handleUnlockWithPasscode(e: FormEvent) {
    e.preventDefault();
    setGateError(null);

    const cleanPin = gatePin.replace(/\D/g, "").slice(0, 4);
    if (cleanPin.length !== 4) {
      setGateError("Please enter the 4-digit passcode.");
      return;
    }

    setGateLoading(true);
    try {
      const res = await joinSpecificRoom(roomId, cleanPin);
      saveStoredSession(roomId, {
        token: res.participant.token,
        participantId: res.participant.id,
        name: res.participant.name,
      });
      await loadRoom(res.participant.token);
    } catch (err) {
      setGateError(
        err instanceof Error ? err.message : "Failed to unlock room"
      );
    } finally {
      setGateLoading(false);
    }
  }

  function sendTyping(isTyping: boolean) {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "typing", isTyping }));
  }

  function handleDraftChange(value: string) {
    setDraft(value);
    const now = Date.now();
    if (value.trim().length > 0) {
      if (now - lastTypingSentRef.current > 1800) {
        sendTyping(true);
        lastTypingSentRef.current = now;
      }
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => {
        sendTyping(false);
      }, 2400);
    } else {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      sendTyping(false);
    }
  }

  function selectReply(msg: ChatMessage) {
    setReplyingTo(msg);
    inputRef.current?.focus();
  }

  function handleSendText() {
    const text = draft.trim();
    if (!text) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setComposerError("Reconnecting... please try again.");
      return;
    }
    setComposerError(null);
    ws.send(
      JSON.stringify({
        type: "chat",
        text,
        replyToId: replyingTo?.id,
      })
    );
    setDraft("");
    setReplyingTo(null);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    sendTyping(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendText();
    }
  }

  async function handleImageFiles(files: FileList | File[]) {
    if (!token) return;
    const file = Array.from(files).find((f) => f.type.startsWith("image/"));
    if (!file) return;

    setComposerError(null);
    setUploadingImage(true);
    try {
      const prepared = await prepareImageForUpload(file);
      await uploadRoomImage(roomId, token, prepared, replyingTo?.id);
      setReplyingTo(null);
    } catch (err) {
      setComposerError(
        err instanceof Error ? err.message : "Failed to upload image"
      );
    } finally {
      setUploadingImage(false);
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.files;
    if (items && items.length > 0) {
      const hasImage = Array.from(items).some((f) =>
        f.type.startsWith("image/")
      );
      if (hasImage) {
        e.preventDefault();
        void handleImageFiles(items);
      }
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files?.length) {
      void handleImageFiles(e.dataTransfer.files);
    }
  }

  async function handleDownloadImage(url: string, filename: string) {
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename || "image";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  async function handleToggleNotifications() {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setComposerError("Notifications are not supported in this browser.");
      return;
    }

    if (notificationsEnabled) {
      setNotificationsEnabled(false);
      window.localStorage.setItem("hush_notifications_enabled", "false");
      return;
    }

    let permission = Notification.permission;
    if (permission === "default") {
      permission = await Notification.requestPermission();
    }

    if (permission === "granted") {
      setNotificationsEnabled(true);
      window.localStorage.setItem("hush_notifications_enabled", "true");
    } else {
      setComposerError("Notification permission was denied in browser settings.");
    }
  }

  async function handleCopyPasscode() {
    if (!passcode) return;
    try {
      await navigator.clipboard.writeText(passcode);
      setCopiedPin(true);
      setTimeout(() => setCopiedPin(false), 1800);
    } catch {
      // Ignore clipboard errors
    }
  }

  async function handleConfirmEndSession() {
    if (!token) return;
    setEndingSession(true);
    try {
      await endRoomSession(roomId, token);
      clearStoredSession(roomId);
      setShowEndConfirm(false);
      setEndedInfo({
        title: "Session ended",
        subtitle:
          "All chat history and shared images have been permanently deleted.",
      });
      setPhase("ended");
    } catch (err) {
      setComposerError(
        err instanceof Error ? err.message : "Failed to end session"
      );
      setShowEndConfirm(false);
    } finally {
      setEndingSession(false);
    }
  }

  const onlineCount = useMemo(
    () => participants.filter((p) => p.online).length,
    [participants]
  );

  // Loading state
  if (phase === "loading") {
    return (
      <main className="flex-1 flex items-center justify-center p-6">
        <Loader2 className="h-5 w-5 animate-spin text-zinc-400" />
      </main>
    );
  }

  // Passcode Gate
  if (phase === "passcode_gate") {
    return (
      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-xs rounded-2xl border border-[#2a3942] bg-[#202c33] p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 text-[#00a884]" />
            <h1 className="text-sm font-medium text-[#e9edef]">
              Enter 4-digit passcode
            </h1>
          </div>

          <form onSubmit={handleUnlockWithPasscode} className="space-y-4">
            <input
              id="gate-pin"
              type="tel"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              maxLength={4}
              autoFocus
              disabled={gateLoading}
              value={gatePin}
              onChange={(e) =>
                setGatePin(e.target.value.replace(/\D/g, "").slice(0, 4))
              }
              placeholder="• • • •"
              className="w-full rounded-xl border border-[#2a3942] bg-[#111b21] px-4 py-3 text-center text-2xl tracking-[0.5em] text-[#e9edef] placeholder:text-[#8696a0]/50 placeholder:tracking-[0.35em] focus:border-[#00a884] focus:outline-none disabled:opacity-60"
            />

            {gateError && (
              <p className="text-center text-xs text-rose-400">{gateError}</p>
            )}

            <button
              type="submit"
              disabled={gateLoading || gatePin.length !== 4}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#00a884] px-4 py-2.5 text-sm font-medium text-[#0b141a] transition hover:bg-[#06cf9c] disabled:opacity-50 cursor-pointer"
            >
              {gateLoading && <Loader2 className="h-4 w-4 animate-spin" />}
              {gateLoading ? "Joining..." : "Join"}
            </button>
          </form>

          <button
            type="button"
            onClick={() => router.push("/")}
            className="w-full inline-flex items-center justify-center gap-1.5 text-xs text-zinc-500 hover:text-zinc-300 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </button>
        </div>
      </main>
    );
  }

  // Ended / Not Found view
  if (phase === "ended") {
    return (
      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-xs rounded-2xl border border-[#2a3942] bg-[#202c33] p-6 text-center space-y-4">
          <div className="space-y-1.5">
            <h1 className="text-base font-medium text-[#e9edef]">
              {endedInfo.title}
            </h1>
            <p className="text-xs text-[#8696a0]">{endedInfo.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              window.location.href = "/";
            }}
            className="w-full rounded-xl bg-[#00a884] px-4 py-2.5 text-sm font-medium text-[#0b141a] transition hover:bg-[#06cf9c] cursor-pointer"
          >
            Home
          </button>
        </div>
      </main>
    );
  }

  // Active Chat Room
  return (
    <div
      className="flex flex-col h-dvh overflow-hidden bg-[#0b141a] text-[#e9edef] relative"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      {/* Drag & drop overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-zinc-950/85 backdrop-blur-sm border-2 border-dashed border-zinc-600 m-3 rounded-2xl pointer-events-none">
          <div className="text-center space-y-1.5">
            <ImagePlus className="h-8 w-8 text-zinc-300 mx-auto" />
            <p className="text-sm text-zinc-200">Drop image to send</p>
          </div>
        </div>
      )}

      {/* Minimal Header */}
      <header className="shrink-0 border-b border-[#202c33] bg-[#202c33]/90 backdrop-blur px-4 py-2.5">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleCopyPasscode}
              title="Copy 4-digit passcode"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#2a3942] bg-[#111b21] px-3 py-1 text-xs text-[#e9edef] hover:border-[#00a884]/60 transition cursor-pointer"
            >
              <span className="text-[#8696a0]">PIN</span>
              <span className="tracking-widest font-medium text-[#00a884]">
                {passcode}
              </span>
              {copiedPin ? (
                <Check className="h-3 w-3 text-[#00a884]" />
              ) : (
                <Copy className="h-3 w-3 text-[#8696a0]" />
              )}
            </button>

            {/* Overlapping participant avatars with online status */}
            <div className="flex items-center -space-x-1.5">
              {participants.map((p) => (
                <ParticipantAvatar
                  key={p.id}
                  name={`${p.name}${p.id === me?.id ? " (you)" : ""}${
                    p.online ? " · online" : " · offline"
                  }`}
                  color={p.avatarColor}
                  icon={p.avatarIcon}
                  size="sm"
                  online={p.online}
                  showStatusDot
                />
              ))}
            </div>

            <span className="text-[11px] text-zinc-500">
              {onlineCount}/{maxParticipants}
            </span>

            {!wsConnected && (
              <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToggleNotifications}
              title={
                notificationsEnabled
                  ? "Notifications enabled (click to mute)"
                  : "Enable notifications"
              }
              aria-label={
                notificationsEnabled
                  ? "Disable notifications"
                  : "Enable notifications"
              }
              className={`flex h-7 w-7 items-center justify-center rounded-full border transition cursor-pointer ${
                notificationsEnabled
                  ? "border-[#00a884]/50 bg-[#00a884]/15 text-[#00a884]"
                  : "border-[#2a3942] bg-[#111b21] text-[#8696a0] hover:text-[#e9edef]"
              }`}
            >
              {notificationsEnabled ? (
                <Bell className="h-3.5 w-3.5" />
              ) : (
                <BellOff className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowEndConfirm(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/70 px-3 py-1 text-xs text-rose-400 hover:bg-rose-500/10 hover:border-rose-500/30 transition cursor-pointer"
            >
              <Power className="h-3 w-3" />
              End
            </button>
          </div>
        </div>
      </header>

      {/* Messages area */}
      <main className="flex-1 overflow-y-auto no-scrollbar px-3 py-3">
        <div className="max-w-3xl mx-auto space-y-1.5">
          {messages.map((msg) => {
            if (msg.type === "system") {
              return (
                <div key={msg.id} className="flex justify-center py-0.5">
                  <span className="text-[11px] text-zinc-500">
                    {msg.text}
                  </span>
                </div>
              );
            }

            const isMine = msg.senderId === me?.id;
            const sender = participantMap[msg.senderId];
            const imgUrl =
              msg.type === "image" && msg.imageId && token
                ? getImageUrl(roomId, msg.imageId, token)
                : null;

            return (
              <SwipeableRow
                key={msg.id}
                onSwipeReply={() => selectReply(msg)}
              >
                <div
                  className={`group flex items-end gap-2 ${
                    isMine ? "justify-end" : "justify-start"
                  }`}
                >
                  {!isMine && sender && (
                    <ParticipantAvatar
                      name={sender.name}
                      color={sender.avatarColor}
                      icon={sender.avatarIcon}
                      size="xs"
                    />
                  )}

                  {isMine && (
                    <button
                      type="button"
                      onClick={() => selectReply(msg)}
                      title="Reply"
                      className="opacity-0 group-hover:opacity-100 p-1 text-zinc-600 hover:text-zinc-300 transition cursor-pointer"
                    >
                      <Reply className="h-3.5 w-3.5" />
                    </button>
                  )}

                  <div
                    className={`max-w-[78%] sm:max-w-[65%] rounded-2xl px-3 py-1.5 text-sm leading-snug break-words ${
                      isMine
                        ? "bg-[#005c4b] text-[#e9edef] rounded-br-sm"
                        : "bg-[#202c33] text-[#e9edef] rounded-bl-sm"
                    }`}
                  >
                    {/* Quoted reply snippet */}
                    {msg.replyTo && (
                      <div
                        className={`mb-1 rounded-lg border-l-2 border-[#00a884] px-2.5 py-1 text-xs ${
                          isMine
                            ? "bg-[#025144] text-[#d1d7db]"
                            : "bg-[#182229] text-[#d1d7db]"
                        }`}
                      >
                        <div className="font-medium text-[11px] text-[#00a884]">
                          {msg.replyTo.senderName}
                        </div>
                        <div className="truncate opacity-85">
                          {msg.replyTo.type === "image"
                            ? "Photo"
                            : msg.replyTo.text}
                        </div>
                      </div>
                    )}

                    {msg.type === "text" && (
                      <p className="whitespace-pre-wrap">{msg.text}</p>
                    )}

                    {msg.type === "image" && imgUrl && (
                      <div className="relative group/img">
                        <button
                          type="button"
                          onClick={() =>
                            setLightboxImage({
                              url: imgUrl,
                              name: msg.imageName || "Shared image",
                            })
                          }
                          className="block text-left cursor-pointer"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={imgUrl}
                            alt={msg.imageName || "Shared image"}
                            className="max-h-64 rounded-xl object-contain"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDownloadImage(
                              imgUrl,
                              msg.imageName || "image"
                            );
                          }}
                          title="Download image"
                          aria-label="Download image"
                          className="absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-sm hover:bg-black/85 transition cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    <div
                      className={`mt-0.5 flex items-center gap-1 text-[10px] leading-none text-[#8696a0] ${
                        isMine ? "justify-end" : "justify-start"
                      }`}
                    >
                      <span>{formatTime(msg.createdAt)}</span>
                      {isMine &&
                        (() => {
                          const myId = me?.id;
                          const isRead = Boolean(
                            myId && msg.readBy?.some((id) => id !== myId)
                          );
                          const isDelivered = Boolean(
                            myId && msg.deliveredTo?.some((id) => id !== myId)
                          );
                          if (isRead) {
                            return (
                              <CheckCheck
                                aria-label="Read"
                                className="h-3.5 w-3.5 text-[#53bdeb]"
                              />
                            );
                          }
                          if (isDelivered) {
                            return (
                              <CheckCheck
                                aria-label="Delivered"
                                className="h-3.5 w-3.5 text-[#8696a0]"
                              />
                            );
                          }
                          return (
                            <Check
                              aria-label="Sent"
                              className="h-3.5 w-3.5 text-[#8696a0]"
                            />
                          );
                        })()}
                    </div>
                  </div>

                  {!isMine && (
                    <button
                      type="button"
                      onClick={() => selectReply(msg)}
                      title="Reply"
                      className="opacity-0 group-hover:opacity-100 p-1 text-zinc-600 hover:text-zinc-300 transition cursor-pointer"
                    >
                      <Reply className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </SwipeableRow>
            );
          })}

          {/* WhatsApp-style typing bubble with overlapping logos + bouncing dots */}
          {typingParticipants.length > 0 && (
            <div className="flex items-center gap-2 pt-1">
              <div className="flex items-center -space-x-2">
                {typingParticipants.map((p) => (
                  <ParticipantAvatar
                    key={p.id}
                    name={p.name}
                    color={p.avatarColor}
                    icon={p.avatarIcon}
                    size="sm"
                  />
                ))}
              </div>
              <div className="inline-flex items-center gap-1 rounded-2xl rounded-bl-sm bg-[#202c33] px-3.5 py-2.5">
                <span
                  className="typing-dot h-1.5 w-1.5 rounded-full bg-[#00a884]"
                  style={{ animationDelay: "0ms" }}
                />
                <span
                  className="typing-dot h-1.5 w-1.5 rounded-full bg-[#00a884]"
                  style={{ animationDelay: "180ms" }}
                />
                <span
                  className="typing-dot h-1.5 w-1.5 rounded-full bg-[#00a884]"
                  style={{ animationDelay: "360ms" }}
                />
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>
      </main>

      {/* Composer */}
      <footer className="shrink-0 border-t border-[#202c33] bg-[#111b21] px-4 py-2.5">
        <div className="max-w-3xl mx-auto space-y-2">
          {/* Reply preview bar */}
          {replyingTo && (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[#202c33] px-3 py-2 text-xs">
              <div className="min-w-0 border-l-2 border-[#00a884] pl-2.5">
                <div className="font-medium text-[#00a884]">
                  {replyingTo.senderName}
                </div>
                <div className="truncate text-[#8696a0]">
                  {replyingTo.type === "image" ? "Photo" : replyingTo.text}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReplyingTo(null)}
                aria-label="Cancel reply"
                className="text-[#8696a0] hover:text-[#e9edef] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {composerError && (
            <div className="flex items-center justify-between rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
              <span>{composerError}</span>
              <button
                type="button"
                onClick={() => setComposerError(null)}
                className="text-rose-300 hover:text-rose-100 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleImageFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />

            <button
              type="button"
              disabled={uploadingImage}
              onClick={() => fileInputRef.current?.click()}
              title="Share image"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#202c33] text-[#8696a0] hover:text-[#e9edef] disabled:opacity-50 transition cursor-pointer"
            >
              {uploadingImage ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ImagePlus className="h-4 w-4" />
              )}
            </button>

            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder="Message"
              className="flex-1 resize-none rounded-2xl bg-[#2a3942] px-4 py-2.5 text-sm text-[#e9edef] placeholder:text-[#8696a0] focus:outline-none max-h-32"
            />

            <button
              type="button"
              onClick={handleSendText}
              disabled={!draft.trim()}
              aria-label="Send message"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#00a884] text-[#0b141a] hover:bg-[#06cf9c] disabled:opacity-35 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </div>
      </footer>

      {/* End Session Confirmation Modal */}
      {showEndConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-xs rounded-2xl border border-zinc-800 bg-zinc-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              <h2 className="text-sm font-medium text-zinc-100">
                End chat session?
              </h2>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              This will disconnect everyone and permanently delete all messages
              and images.
            </p>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={endingSession}
                onClick={() => setShowEndConfirm(false)}
                className="rounded-xl border border-zinc-800 px-3.5 py-2 text-xs text-zinc-300 hover:bg-zinc-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={endingSession}
                onClick={handleConfirmEndSession}
                className="rounded-xl bg-rose-500 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-400 disabled:opacity-50 cursor-pointer"
              >
                {endingSession ? "Ending..." : "End"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Lightbox */}
      {lightboxImage && (
        <div
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
        >
          <div className="absolute top-4 right-4 flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleDownloadImage(
                  lightboxImage.url,
                  lightboxImage.name
                );
              }}
              aria-label="Download image"
              title="Download image"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-900/90 border border-zinc-700 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            >
              <Download className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              aria-label="Close image preview"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-900/90 border border-zinc-700 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxImage.url}
            alt={lightboxImage.name}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}

export default function ChatRoomPage() {
  return (
    <Suspense
      fallback={
        <main className="flex-1 flex items-center justify-center p-6">
          <Loader2 className="h-5 w-5 animate-spin text-zinc-400" />
        </main>
      }
    >
      <ChatRoomContent />
    </Suspense>
  );
}
