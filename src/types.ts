import { Server as HttpServer } from "http";
import { Server as SocketIOServer, Socket } from "socket.io";
import { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

export type DrizzleDB = NodePgDatabase<typeof schema>;

export interface User {
  id: string;
  externalId: string;
  username: string;
  avatarUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Conversation {
  id: string;
  name: string | null;
  type: string;
  participants: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChatServerConfig {
  server: HttpServer;
  db: DrizzleDB;
  authenticate: (
    socket: Socket
  ) => Promise<{ id: string; username: string; avatarUrl?: string }>;
  onConnect?: (user: User, socket: Socket) => void | Promise<void>;
  onDisconnect?: (user: User, socket: Socket) => void | Promise<void>;
  onConversationCreated?: (
    conversation: Conversation,
    creatorId?: string
  ) => void | Promise<void>;
  /**
   * Handle incoming messages.
   * Return the message object to proceed with default behavior (save & broadcast).
   * Return null or throw error to stop processing.
   */
  handleMessage?: (
    message: Message,
    socket: Socket
  ) => Promise<Message | void | null>;
}

export interface ChatServer {
  io: SocketIOServer;

  // User Management
  createUser(user: {
    externalId: string;
    username: string;
    avatarUrl?: string;
  }): Promise<User>;
  getUser(userId: string): Promise<User | null>;
  getUserByExternalId(externalId: string): Promise<User | null>;
  updateUser(userId: string, data: Partial<User>): Promise<User>;

  // Conversation Management
  createConversation(data: {
    participantIds: string[];
    type?: "direct" | "group";
    name?: string;
  }): Promise<Conversation>;
  getConversation(conversationId: string): Promise<Conversation | null>;
  getUserConversations(userId: string): Promise<Conversation[]>;
  updateConversation(
    conversationId: string,
    data: Partial<Conversation>
  ): Promise<Conversation>;
  deleteConversation(conversationId: string): Promise<void>;

  // Participants
  addParticipant(conversationId: string, userId: string): Promise<void>;
  removeParticipant(conversationId: string, userId: string): Promise<void>;

  // Messaging
  sendMessage(data: {
    conversationId: string;
    senderId: string;
    content: string;
  }): Promise<Message>;
  getMessages(
    conversationId: string,
    limit?: number,
    offset?: number
  ): Promise<Message[]>;

  // Real-time Control
  broadcast(event: string, data: any): void;
  sendToUser(userId: string, event: string, data: any): void;
}
