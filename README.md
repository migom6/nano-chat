# Socket.IO Chat Server Library

A reusable, database-backed chat server library for Node.js applications using Socket.IO, Drizzle ORM, and PostgreSQL.

## Features

- **Plug & Play**: Attach to any Node.js HTTP server.
- **Database Backed**: Automatically handles persistence for users, conversations, and messages using Drizzle ORM.
- **Flexible Auth**: Integrate with your existing authentication system.
- **Group Support**: Supports 1-on-1 and group conversations.
- **Hooks & Routing**: Intercept messages, handle connection events, and route messages to different handlers (e.g., bots).
- **Type-Safe**: Written in TypeScript with full type definitions.

## Installation

```bash
npm install socket-io-chat-library socket.io drizzle-orm pg
```

## Usage

### Server-Side

```typescript
import { createServer } from 'http';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { setupChatServer, schema } from 'socket-io-chat-library';

async function main() {
  // 1. Setup Database
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const db = drizzle(client, { schema });

  // 2. Setup HTTP Server
  const httpServer = createServer();

  // 3. Initialize Chat Library
  const chat = setupChatServer({
    server: httpServer,
    db: db,
    authenticate: async (socket) => {
      // Verify token from socket.handshake.auth.token
      // Return minimal user info
      return { id: 'user-external-id', username: 'Alice' };
    },
    // Optional: Lifecycle Hooks
    onConnect: (user, socket) => {
      console.log(`${user.username} connected`);
    },
    // Optional: Message Routing / Custom Handling
    handleMessage: async (message, socket) => {
      if (message.content.startsWith('/bot')) {
        console.log('Bot command received');
        return null; // Return null to prevent default saving/broadcasting
      }
      return message; // Return message to proceed
    }
  });

  httpServer.listen(3000, () => {
    console.log('Server running on port 3000');
  });
  
  // You can also use the `chat` instance to perform actions programmatically:
  // await chat.createConversation({ ... });
  // await chat.sendMessage({ ... });
}

main();
```

### Client-Side

```typescript
import { io } from 'socket.io-client';

const socket = io('http://localhost:3000', {
  auth: { token: 'my-secret-token' }
});

socket.on('connect', () => {
  console.log('Connected');
  
  // Join a conversation
  socket.emit('join_conversation', { conversationId: '...' });
});

socket.on('new_message', (msg) => {
  console.log('New message:', msg);
});

// Send a message
socket.emit('send_message', { 
  conversationId: '...', 
  content: 'Hello World' 
});
```

## Database Schema

The library provides Drizzle schema definitions which you should use to run migrations.

- `chat_users`
- `conversations`
- `messages`

## API Reference

See `src/types.ts` for full type definitions of the `ChatServer` interface.

