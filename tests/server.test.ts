import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer } from "http";
import { io as Client } from "socket.io-client";
import { setupChatServer } from "../src/server";
import { ChatServer } from "../src/types";
import { AddressInfo } from "net";
import { Client as PgClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../src/schema";

const CONNECTION_STRING = process.env.TEST_DATABASE_URL;

if (!CONNECTION_STRING) {
  throw new Error(
    "TEST_DATABASE_URL or DATABASE_URL environment variable is required."
  );
}

describe("Chat Server Integration", () => {
  let httpServer: any;
  let chatServer: ChatServer;
  let port: number;
  let pgClient: PgClient;

  beforeAll(async () => {
    // Setup DB Connection
    pgClient = new PgClient({ connectionString: CONNECTION_STRING });
    await pgClient.connect();
    const db = drizzle(pgClient, { schema });

    // Setup Server
    httpServer = createServer();
    chatServer = setupChatServer({
      server: httpServer,
      db: db,
      authenticate: async () => ({
        id: "user-test-1",
        username: "TestUser",
        avatarUrl: "http://example.com/avatar",
      }),
      onConnect: (user) => console.log(`Test User Connected: ${user.username}`),
      onConversationCreated: async (conv) => {
        // Add AI Agent to conversation
        let aiUser = await chatServer.getUserByExternalId("ai-agent");
        if (!aiUser)
          aiUser = await chatServer.createUser({
            externalId: "ai-agent",
            username: "AI_Bot",
          });

        await chatServer.addParticipant(conv.id, aiUser.id);
      },
      handleMessage: async (msg, socket) => {
        // If message is NOT from AI Agent, reply
        const aiUser = await chatServer.getUserByExternalId("ai-agent");
        // Use setTimeout to simulate async reply and not block the current message flow?
        // Or just await. But we want the reply to be a *separate* message.
        // handleMessage intercepts the *incoming* message.
        // We should let the incoming message proceed, and *then* trigger the reply.

        if (aiUser && msg.senderId !== aiUser.id) {
          setTimeout(async () => {
            await chatServer.sendMessage({
              conversationId: msg.conversationId,
              senderId: aiUser.id,
              content: "I am AI",
            });
          }, 50);
        }
        return msg;
      },
    });

    return new Promise<void>((resolve) => {
      httpServer.listen(() => {
        port = (httpServer.address() as AddressInfo).port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    chatServer.io.close();
    httpServer.close();
    await pgClient.end();
  });

  it("should allow a client to connect and authenticate", async () => {
    const client = Client(`http://localhost:${port}`, {
      auth: { token: "test-token" },
    });

    await new Promise<void>((resolve, reject) => {
      client.on("connect", () => {
        expect(client.connected).toBe(true);
        client.disconnect();
        resolve();
      });

      client.on("connect_error", (err) => {
        reject(err);
      });
    });
  });

  it("should create a conversation via API", async () => {
    // Ensure users exist (created by connect usually, but here we might need to create manually if they haven't connected)
    let user1 = await chatServer.getUserByExternalId("user-test-1");
    if (!user1)
      user1 = await chatServer.createUser({
        externalId: "user-test-1",
        username: "TestUser",
      });

    let user2 = await chatServer.getUserByExternalId("user-test-2");
    if (!user2)
      user2 = await chatServer.createUser({
        externalId: "user-test-2",
        username: "TestUser2",
      });

    const conv = await chatServer.createConversation({
      participantIds: [user1.id, user2.id],
      type: "direct",
      name: "Test Chat",
    });

    expect(conv).toBeDefined();
    expect(conv.name).toBe("Test Chat");
    expect(conv.participants).toContain(user1.id);
    expect(conv.participants).toContain(user2.id);
  });

  it("should send and receive messages via Socket.IO", async () => {
    // Ensure user exists
    let user1 = await chatServer.getUserByExternalId("user-test-1");
    if (!user1)
      user1 = await chatServer.createUser({
        externalId: "user-test-1",
        username: "TestUser",
      });

    // Create a conversation first with internal ID
    const conv = await chatServer.createConversation({
      participantIds: [user1.id], // Only me for this test
      type: "direct",
    });

    const client = Client(`http://localhost:${port}`, {
      auth: { token: "test-token" },
    });

    await new Promise<void>((resolve, reject) => {
      client.on("connect", () => {
        // Join conversation
        client.emit("join_conversation", { conversationId: conv.id });
      });

      client.on("joined_conversation", () => {
        // Send message
        client.emit("send_message", {
          conversationId: conv.id,
          content: "Hello World from Test",
        });
      });

      client.on("new_message", (msg) => {
        try {
          expect(msg.content).toBe("Hello World from Test");
          expect(msg.conversationId).toBe(conv.id);
          client.disconnect();
          resolve();
        } catch (e) {
          reject(e);
        }
      });

      client.on("error", (err) => reject(err));
    });
  });

  it("should support an AI agent auto-reply bot", async () => {
    // Ensure user exists
    let user1 = await chatServer.getUserByExternalId("user-test-1");
    if (!user1)
      user1 = await chatServer.createUser({
        externalId: "user-test-1",
        username: "TestUser",
      });

    // Create a conversation (this triggers onConversationCreated -> adds AI bot)
    const conv = await chatServer.createConversation({
      participantIds: [user1.id],
      type: "direct",
    });

    const client = Client(`http://localhost:${port}`, {
      auth: { token: "test-token" },
    });

    await new Promise<void>((resolve, reject) => {
      let messageCount = 0;

      client.on("connect", () => {
        client.emit("join_conversation", { conversationId: conv.id });
      });

      client.on("joined_conversation", () => {
        client.emit("send_message", {
          conversationId: conv.id,
          content: "Hello Bot",
        });
      });

      client.on("new_message", (msg) => {
        messageCount++;
        if (msg.content === "Hello Bot") {
          // Verify my message was sent
        } else if (msg.content === "I am AI") {
          // Verify bot reply
          expect(msg.conversationId).toBe(conv.id);
          // Success!
          client.disconnect();
          resolve();
        }
      });

      client.on("error", (err) => reject(err));

      // Timeout failsafe handled by test runner usually, but we can add explicit if needed
    });
  });
});
