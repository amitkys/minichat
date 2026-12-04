export interface Env {
  ROOM_REGISTRY: DurableObjectNamespace;
  CHAT_ROOM: DurableObjectNamespace;
  ALLOWED_ORIGIN?: string;
}

export interface RoomMeta {
  roomId: string;
  passcode: string;
  maxParticipants: number;
  createdAt: number;
  ended: boolean;
}

export interface Participant {
  id: string;
  name: string;
  avatarColor: string;
  avatarIcon: string;
  token: string;
  online: boolean;
  joinedAt: number;
  lastSeen: number;
}

export interface PublicParticipant {
  id: string;
  name: string;
  avatarColor: string;
  avatarIcon: string;
  online: boolean;
  joinedAt: number;
}

export type MessageType = "text" | "image" | "system";

export interface ReplyPreview {
  id: string;
  senderName: string;
  type: MessageType;
  text?: string;
}

export interface ChatMessage {
  id: string;
  type: MessageType;
  senderId: string;
  senderName: string;
  text?: string;
  imageId?: string;
  imageName?: string;
  imageSize?: number;
  replyTo?: ReplyPreview;
  deliveredTo?: string[];
  readBy?: string[];
  createdAt: number;
}

export interface ImageMeta {
  id: string;
  contentType: string;
  name: string;
  size: number;
  chunkCount: number;
}

export interface ReceiptUpdate {
  messageId: string;
  deliveredTo: string[];
  readBy: string[];
}

export type ServerWsEvent =
  | { type: "message"; message: ChatMessage }
  | { type: "receipts"; updates: ReceiptUpdate[] }
  | { type: "presence"; participants: PublicParticipant[] }
  | {
      type: "typing";
      participantId: string;
      name: string;
      isTyping: boolean;
    }
  | {
      type: "session_ended";
      endedBy: string;
      reason: "ended_by_user" | "inactivity";
    }
  | { type: "pong" };

export type ClientWsEvent =
  | { type: "chat"; text: string; replyToId?: string }
  | { type: "typing"; isTyping: boolean }
  | { type: "presence"; online: boolean }
  | { type: "ack"; messageId: string; status: "delivered" | "read" }
  | { type: "ack_all_read" }
  | { type: "ping" };

