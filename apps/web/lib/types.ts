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

export interface RoomStateResponse {
  roomId: string;
  passcode: string;
  maxParticipants: number;
  me: {
    id: string;
    name: string;
  };
  participants: PublicParticipant[];
  messages: ChatMessage[];
}

export interface CreateOrJoinResponse {
  roomId: string;
  passcode?: string;
  maxParticipants: number;
  participant: {
    id: string;
    name: string;
    token: string;
  };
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
