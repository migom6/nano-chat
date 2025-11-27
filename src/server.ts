import { Server as SocketIOServer, Socket } from "socket.io";
import { eq, arrayContains, desc } from "drizzle-orm";
import {
  ChatServer,
  ChatServerConfig,
  Conversation,
  Message,
  User,
} from "./types";
import { chatUsers, conversations, messages } from "./schema";

export function setupChatServer(config: ChatServerConfig): ChatServer {
  const io = new SocketIOServer(config.server, {
    cors: {
      origin: "*",
    },
  });

  // --- API Implementation ---

  const api: ChatServer = {
    io,

    // User Management
    async createUser(data) {
      const [user] = await config.db
        .insert(chatUsers)
        .values({
          externalId: data.externalId,
          username: data.username,
          avatarUrl: data.avatarUrl,
        })
        .returning();
      return user;
    },

    async getUser(userId) {
      const [user] = await config.db
        .select()
        .from(chatUsers)
        .where(eq(chatUsers.id, userId));
      return user || null;
    },

    async getUserByExternalId(externalId) {
      const [user] = await config.db
        .select()
        .from(chatUsers)
        .where(eq(chatUsers.externalId, externalId));
      return user || null;
    },

    async updateUser(userId, data) {
      const [updated] = await config.db
        .update(chatUsers)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(chatUsers.id, userId))
        .returning();
      return updated;
    },

    // Conversation Management
    async createConversation(data) {
      const [conv] = await config.db
        .insert(conversations)
        .values({
          participants: data.participantIds,
          type: data.type || "direct",
          name: data.name,
        })
        .returning();

      // Join users to room if they are online?
      // We can't easily check "online" without maintaining state, but we can emit an event
      data.participantIds.forEach((uid) => {
        api.sendToUser(uid, "conversation_created", conv);
      });

      if (config.onConversationCreated) {
        // Try to infer creator if possible, or just pass undefined
        // We don't track creator explicitly in DB (unless first participant?)
        await config.onConversationCreated(conv);
      }

      return conv;
    },

    async getConversation(conversationId) {
      const [conv] = await config.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId));
      return conv || null;
    },

    async getUserConversations(userId) {
      // Postgres array operator: participants @> ARRAY[userId]
      return await config.db
        .select()
        .from(conversations)
        .where(arrayContains(conversations.participants, [userId]));
    },

    async updateConversation(conversationId, data) {
      const [updated] = await config.db
        .update(conversations)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(conversations.id, conversationId))
        .returning();
      return updated;
    },

    async deleteConversation(conversationId) {
      await config.db
        .delete(conversations)
        .where(eq(conversations.id, conversationId));
    },

    // Participants
    async addParticipant(conversationId, userId) {
      const conv = await api.getConversation(conversationId);
      if (!conv) throw new Error("Conversation not found");

      if (!conv.participants.includes(userId)) {
        const newParticipants = [...conv.participants, userId];
        await api.updateConversation(conversationId, {
          participants: newParticipants,
        });

        // Notify
        api.sendToUser(userId, "added_to_conversation", conv);
        io.to(`conversation:${conversationId}`).emit("participant_added", {
          conversationId,
          userId,
        });
      }
    },

    async removeParticipant(conversationId, userId) {
      const conv = await api.getConversation(conversationId);
      if (!conv) throw new Error("Conversation not found");

      const newParticipants = conv.participants.filter((p) => p !== userId);
      await api.updateConversation(conversationId, {
        participants: newParticipants,
      });

      api.sendToUser(userId, "removed_from_conversation", { conversationId });
      io.to(`conversation:${conversationId}`).emit("participant_removed", {
        conversationId,
        userId,
      });
    },

    // Messaging
    async sendMessage(data) {
      const [message] = await config.db
        .insert(messages)
        .values({
          conversationId: data.conversationId,
          senderId: data.senderId,
          content: data.content,
        })
        .returning();

      // Broadcast to room
      io.to(`conversation:${data.conversationId}`).emit("new_message", message);
      return message;
    },

    async getMessages(conversationId, limit = 50, offset = 0) {
      return await config.db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(desc(messages.createdAt))
        .limit(limit)
        .offset(offset);
    },

    // Real-time Control
    broadcast(event, data) {
      io.emit(event, data);
    },

    sendToUser(userId, event, data) {
      io.to(`user:${userId}`).emit(event, data);
    },
  };

  // --- Socket.IO Middleware & Events ---

  io.use(async (socket, next) => {
    try {
      const authResult = await config.authenticate(socket);
      if (!authResult) {
        return next(new Error("Authentication failed"));
      }

      // Ensure user exists in our DB
      let user = await api.getUserByExternalId(authResult.id);
      if (!user) {
        user = await api.createUser({
          externalId: authResult.id,
          username: authResult.username,
          avatarUrl: authResult.avatarUrl,
        });
      } else if (
        user.username !== authResult.username ||
        user.avatarUrl !== authResult.avatarUrl
      ) {
        // Update if changed
        user = await api.updateUser(user.id, {
          username: authResult.username,
          avatarUrl: authResult.avatarUrl,
        });
      }

      // Attach user to socket
      socket.data.user = user;
      next();
    } catch (err) {
      next(new Error("Authentication error"));
    }
  });

  io.on("connection", async (socket) => {
    const user = socket.data.user as User;

    // Join user's personal room for direct notifications
    socket.join(`user:${user.id}`);

    if (config.onConnect) {
      await config.onConnect(user, socket);
    }

    // Socket Events

    socket.on("join_conversation", async ({ conversationId }) => {
      const conv = await api.getConversation(conversationId);
      if (conv && conv.participants.includes(user.id)) {
        socket.join(`conversation:${conversationId}`);
        socket.emit("joined_conversation", { conversationId });
      } else {
        socket.emit("error", {
          message: "Conversation not found or access denied",
        });
      }
    });

    socket.on("leave_conversation", ({ conversationId }) => {
      socket.leave(`conversation:${conversationId}`);
    });

    socket.on("send_message", async ({ conversationId, content }) => {
      try {
        // Verify participation
        const conv = await api.getConversation(conversationId);
        if (!conv || !conv.participants.includes(user.id)) {
          return socket.emit("error", { message: "Access denied" });
        }

        let messageData: Message = {
          id: "temp-id", // will be replaced by DB
          conversationId,
          senderId: user.id,
          content,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        // Handle Message Hook / Routing
        if (config.handleMessage) {
          const result = await config.handleMessage(messageData, socket);
          if (result === null || result === undefined) return; // Stop processing
          // If result is a modified message object, use it (though ID won't be real yet)
          // For now, we assume handleMessage is for side effects or validation,
          // if it returns truthy we proceed.
          // If it modified content, we should use that.
          if (result && (result as Message).content) {
            messageData.content = (result as Message).content;
          }
        }

        // Persist and Broadcast
        await api.sendMessage({
          conversationId,
          senderId: user.id,
          content: messageData.content,
        });
      } catch (error: any) {
        socket.emit("error", {
          message: error.message || "Failed to send message",
        });
      }
    });

    socket.on("create_conversation", async (data) => {
      try {
        const conv = await api.createConversation({
          participantIds: [user.id, ...(data.participantIds || [])],
          type: data.type,
          name: data.name,
        });
        socket.emit("conversation_created", conv);
      } catch (error: any) {
        socket.emit("error", { message: error.message });
      }
    });

    socket.on("get_conversations", async () => {
      const convs = await api.getUserConversations(user.id);
      socket.emit("conversations_list", convs);
    });

    socket.on("get_messages", async ({ conversationId, limit, offset }) => {
      const conv = await api.getConversation(conversationId);
      if (conv && conv.participants.includes(user.id)) {
        const msgs = await api.getMessages(conversationId, limit, offset);
        socket.emit("messages_list", { conversationId, messages: msgs });
      } else {
        socket.emit("error", { message: "Access denied" });
      }
    });

    socket.on("disconnect", async () => {
      if (config.onDisconnect) {
        await config.onDisconnect(user, socket);
      }
    });
  });

  return api;
}
