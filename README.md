# 💬 Real-Time Chat Application

A real-time chat application built as part of a backend-focused assessment. The system supports room-based messaging, direct messaging, media sharing, typing indicators, role-based access control within group rooms and updating role of a members in the group.

---

## 🛠️ Tech Stack

| Layer | Technology |
|---|---|
| **Frontend** | Plain HTML + Vanilla JavaScript |
| **Backend** | Node.js + Express |
| **API Layer** | tRPC (type-safe API) |
| **Database** | PostgreSQL via NeonDB |
| **Cache** | Upstash Redis (typing indicators) |
| **Realtime** | Socket.io (WebSockets) |
| **Media Storage** | Cloudinary |

---

## 🏗️ System Architecture

```
┌─────────────────────┐
│   HTML + JS Client  │
│  (Socket.io client) │
└────────┬────────────┘
         │  tRPC (HTTP) + WebSocket
         ▼
┌─────────────────────────────────────────┐
│          Node.js + Express Server        │
│  ┌──────────────┐  ┌──────────────────┐ │
│  │  tRPC Router │  │  Socket.io Server│ │
│  └──────┬───────┘  └────────┬─────────┘ │
└─────────┼───────────────────┼───────────┘
          │                   │
    ┌─────▼──────┐    ┌───────▼──────┐
    │  NeonDB    │    │ Upstash Redis│
    │ PostgreSQL │    │  (typing)    │
    └────────────┘    └──────────────┘
          │
    ┌─────▼──────┐
    │ Cloudinary │
    │  (media)   │
    └────────────┘
```

### Why this separation?

- **NeonDB (PostgreSQL)** is used as the primary persistent store for all users, rooms, messages, and roles. It is reliable, relational, and ideal for structured chat data.
- **Upstash Redis** is used exclusively for ephemeral typing state. Since typing indicators are temporary (expire in ~2 seconds), Redis is a much better fit than writing to a database. It auto-expires keys with no cleanup required.
- **Cloudinary** handles all media uploads (images, audio, documents), keeping binary data out of the database entirely.
- **Socket.io** handles all real-time events (new messages, typing indicators, online status).
- **tRPC** handles all non-realtime API calls (authentication, fetching rooms, fetching message history) in a fully type-safe way.

---

## 📐 Database Schema (PostgreSQL / NeonDB)

```sql
enum Role {
    ADMIN
    WRITE
    READ
}

enum MessageType {
    TEXT
    AUDIO
    DOCUMENT
    VIDEO
    IMAGE
}

model User {
    id        String   @id @default(cuid())
    email     String   @unique
    username  String   @unique
    password  String
    avatarURL String?
    createdAt DateTime @default(now())
    updatedAt DateTime @updatedAt

    memberships RoomMember[]
    messages    Message[]

    @@map("users")
}

model Room {
    id          String   @id @default(cuid())
    name        String
    description String?
    isGroup     Boolean  @default(true)
    createdAt   DateTime @default(now())
    updatedAt   DateTime @updatedAt

    members  RoomMember[]
    messages Message[]

    @@map("rooms")
}

model RoomMember {
    id       String   @id @default(cuid())
    role     Role     @default(WRITE)
    userId   String
    roomId   String
    user     User     @relation(fields: [userId], references: [id], onDelete: Cascade)
    room     Room     @relation(fields: [roomId], references: [id], onDelete: Cascade)
    joinedAt DateTime @default(now())

    @@unique([userId, roomId])
    @@map("room_members")
}

model Message {
    id            String      @id @default(cuid())
    type          MessageType @default(TEXT)
    content       String?
    fileUrl       String?
    fileName      String?
    fileMimeType  String?
    fileSizeBytes Int?
    isDeleted     Boolean     @default(false)
    createdAt     DateTime    @default(now())
    updatedAt     DateTime    @updatedAt
    senderId      String
    roomId        String
    sender        User        @relation(fields: [senderId], references: [id])
    room          Room        @relation(fields: [roomId], references: [id], onDelete: Cascade)

    @@map("messages")
}

```

---

## ❓ Assessment Questions & Answers

### 1. What are you using for implementing WebSockets?

**Socket.io** is used for all real-time communication between the client and server.

Socket.io was chosen over raw WebSockets because it provides:
- Automatic reconnection on disconnect
- Room-based broadcasting out of the box (`socket.join`, `socket.to`)
- Fallback to HTTP long-polling in environments where WebSockets are blocked
- Easy event-based API

**Server-side setup:**

```javascript
import { Server as HttpServer } from "http";
import { Server as SocketServer, Socket } from "socket.io";
import { verifyToken } from "../utils/jwt";
import prisma from "../config/prisma";
import { typingKeys } from "../config/redis";
import { env } from "../config/env";


interface SendMessagePaylod {
    roomId: string;
    type: "TEXT" | "IMAGE" | "AUDIO" | "VIDEO" | "DOCUMENT";
    content?: string;
    fileUrl?: string;
    fileName?: string;
    fileMimeType?: string;
    fileSizeBytes?: number;
}

interface SocketData {
    userId: string;
    username: string;
    email: string;
}

export const initSocketServer = (httpServer: HttpServer) => {
    const io = new SocketServer(httpServer, {
        cors: {
            origin: "*",
            methods: ["GET", "POST"],
            credentials: true,
        }
    })

    io.use(async (socket, next) => {
        try {
            const token = socket.handshake.auth?.token;
            if (!token) {
                return next(new Error("Authentication token missing"));
            }

            const payload = verifyToken(token);

            socket.data.userId = payload.userId;
            socket.data.username = payload.username;
            socket.data.email = payload.email;

            next();

        } catch (error) {
            next(new Error("Invalid or expired token"));
        }
    });

    io.on("connection", (socket: Socket & { data: SocketData }) => {
        console.log(`connected: ${socket.data.username}`);

        // Join room
        socket.on("room:join", async (roomId: string) => {
            try {
                const membership = await getMembership(socket.data.userId, roomId);
                if (!membership) {
                    socket.emit("error", { message: "You are not a member of this room" });
                }

                await socket.join(roomId);
                console.log(`${socket.data.username} join room ${roomId}`);

            } catch (error) {
                socket.emit("error", { message: "Failed to join room" });
            }
        });

        socket.on("room:leave", async (roomId: string) => {
            await socket.leave(roomId);
            await typingKeys.clearTyping(roomId, socket.data.userId);
            await broadcastTyping(io, roomId, socket.id);
            console.log(`${socket.data.username} left room ${roomId}`);
        })

        // Send Message
        socket.on("message:send", async (payload: SendMessagePaylod) => {
            try {
                const membership = await getMembership(socket.data.userId, payload.roomId);

                if (!membership || membership.role === "READ") {
                    socket.emit("error", {
                        message: "You do not have permission to send messages",
                    });
                    return;
                }

                if (payload.type === "TEXT" && !payload.content?.trim()) {
                    socket.emit("error", { message: "Text message cannot be empty" });
                    return;
                }

                if (payload.type !== "TEXT" && !payload.fileUrl) {
                    socket.emit("error", { message: "File URL is required for media messages" });
                    return;
                }

                const message = await prisma.message.create({
                    data: {
                        type: payload.type,
                        content: payload.content ?? null,
                        fileUrl: payload.fileUrl ?? null,
                        fileName: payload.fileName ?? null,
                        fileMimeType: payload.fileName ?? null,
                        fileSizeBytes: payload.fileSizeBytes ?? null,
                        senderId: socket.data.userId,
                        roomId: payload.roomId
                    },
                    include: {
                        sender: {
                            select: {
                                id: true,
                                username: true,
                                avatarURL: true,
                            }
                        }
                    }
                });
                io.to(payload.roomId).emit("message:new", {
                    id: message.id,
                    roomId: message.roomId,
                    type: message.type,
                    content: message.content,
                    fileUrl: message.fileUrl,
                    fileName: message.fileName,
                    fileSizeBytes: message.fileSizeBytes,
                    createdAt: message.createdAt,
                    sender: message.sender
                })

                await typingKeys.clearTyping(payload.roomId, socket.data.userId);
                await broadcastTyping(io, payload.roomId, socket.id);

            } catch (error) {
                console.error("message:send error", error);
                socket.emit("error", { message: "Failed to send message" });
            }
        });

        // Delete messages
        socket.on("message:delete", async (payload: { messageId: string, roomId: string }) => {
            try {
                const message = await prisma.message.findUnique({
                    where: { id: payload.messageId }
                });
                if (!message) {
                    socket.emit("error", { message: "Message not found" });
                }
                // only sender and admin can delete the message.
                const membership = await getMembership(socket.data.userId, payload.roomId);
                const isAdmin = membership?.role === "ADMIN";
                const isSender = message?.senderId === socket.data.userId;

                if (!isAdmin && !isSender) {
                    socket.emit("error", { message: "You cannot delete this message." });
                    return;
                }
                await prisma.message.update({
                    where: { id: payload.messageId },
                    data: { isDeleted: true }
                });

                io.to(payload.roomId).emit("message:deleted", {
                    messageId: payload.messageId,
                    roomId: payload.roomId
                })

            } catch (error) {
                socket.emit("error", { message: "Failed to delete the message" });
            }
        });

        // Start typing
        socket.on("typing:start", async (payload: { roomId: string }) => {
            try {
                await typingKeys.setTyping(
                    payload.roomId,
                    socket.data.userId,
                    socket.data.username,
                );

                await broadcastTyping(io, payload.roomId, socket.id);

            } catch (error) {
                console.error("typing:start error:", error);
            }
        });

        // Stop typing
        socket.on("typing:stop", async (payload: { roomId: string }) => {
            try {
                await typingKeys.clearTyping(payload.roomId, socket.data.userId);
                await broadcastTyping(io, payload.roomId, socket.id)
            } catch (error) {
                console.error("typing:stop error", error);
            }
        })

        // cleanup when user disconnect
        socket.on("disconnected", async () => {
            console.log(`Disconnected: ${socket.data.username}`);

            const rooms = Array.from(socket.rooms).filter(
                (r) => r !== socket.id
            );

            for (const roomId of rooms) {
                await typingKeys.clearTyping(roomId, socket.data.userId);
                await broadcastTyping(io, roomId, socket.id);
            }
        });
    });

    return io;
};

async function broadcastTyping(io: SocketServer, roomId: string, excludeSocketId: string) {
    const typingUsers = await typingKeys.getTypingUsers(roomId);

    if (excludeSocketId) {
        // Send to everyone EXCEPT the person who is typing
        io.to(roomId).except(excludeSocketId).emit("typing:update", { roomId, typingUsers });
    } else {
        io.to(roomId).emit("typing:update", { roomId, typingUsers });
    }
};

const getMembership = async (userId: string, roomId: string) => {
    const membership = await prisma.roomMember.findUnique({
        where: {
            userId_roomId: { userId, roomId },
        },
    });

    if (!membership) {
        throw new Error("You are not a member of this room");
    }

    return membership;
};
```

**Client-side (plain HTML/JS):**

```javascript
function connectSocket() {
    if (!token) { log("❌ Login first", "error"); return; }

    socket = io(API, { auth: { token } });

    socket.on("connect", () => {
      document.getElementById("connectionDot").className = "dot connected";
      document.getElementById("connectionText").innerText = "Connected";
      setStatus("socketStatus", "✅ Connected — ID: " + socket.id, "success");
      log("✅ Socket connected: " + socket.id);
    });

    socket.on("disconnect", () => {
      document.getElementById("connectionDot").className = "dot";
      document.getElementById("connectionText").innerText = "Disconnected";
      setStatus("socketStatus", "❌ Disconnected", "error");
      log("❌ Socket disconnected", "error");
    });

    socket.on("connect_error", (err) => {
      setStatus("socketStatus", "❌ " + err.message, "error");
      log("❌ Connection error: " + err.message, "error");
    });

    socket.on("error", (data) => {
      log("❌ Socket error: " + data.message, "error");
    });

    socket.on("message:new", (message) => {
      log("📨 message:new — " + message.sender.username + ": " + (message.content || "[file]"), "event");
      addMessage(message);
    });

    socket.on("message:deleted", (data) => {
      log("🗑️ message:deleted — " + data.messageId, "event");
      const el = document.getElementById("msg-" + data.messageId);
      if (el) el.classList.add("deleted");
    });

    socket.on("typing:update", (data) => {
      const indicator = document.getElementById("typingIndicator");
      if (data.typingUsers.length > 0) {
        indicator.innerText = data.typingUsers.join(", ") + " is typing...";
        log("⌨️ typing:update — " + data.typingUsers.join(", "), "event");
      } else {
        indicator.innerText = "";
      }
    });
  }
```

---

### 2. How would you support other message types like audio, documents, etc?

All media (images, audio, documents) is uploaded to **Cloudinary** first. The resulting URL is then sent as a message through Socket.io with a `type` field to distinguish it from plain text.

**Message type structure:**

```javascript
// Text message
{
  type: 'text',
  content: 'Hello!',
  senderId: 'user-uuid',
  roomId: 'room-uuid',
  timestamp: Date.now()
}

// Image message
{
  type: 'image',
  fileUrl: 'https://res.cloudinary.com/.../photo.jpg',
  fileName: 'file-name'
  senderId: 'user-uuid',
  roomId: 'room-uuid',
  timestamp: Date.now()
}

// Audio message
{
  type: 'audio',
  fileUrl: 'https://res.cloudinary.com/.../voice.mp3',
  fileName: 'file-name'
  senderId: 'user-uuid',
  roomId: 'room-uuid',
  timestamp: Date.now()
}

// Document message
{
  type: 'document',
  fileUrl: 'https://res.cloudinary.com/.../report.pdf',
  fileName: 'report.pdf',
  senderId: 'user-uuid',
  roomId: 'room-uuid',
  timestamp: Date.now()
}
```

**Upload flow:**

```
User selects file
      ↓
Frontend uploads directly to Cloudinary
      ↓
Cloudinary returns a public URL
      ↓
Frontend emits 'send-message' with { type, fileUrl } via Socket.io
      ↓
Server saves message to PostgreSQL and broadcasts to room
```

**Frontend rendering by type:**

```javascript
function renderMessage(msg) {
  let html = ''

  if (msg.type === 'text') {
    html = `<p>${msg.content}</p>`
  } else if (msg.type === 'image') {
    html = `<img src="${msg.fileUrl}" style="max-width:200px"/>`
  } else if (msg.type === 'audio') {
    html = `<audio controls src="${msg.fileUrl}"></audio>`
  } else if (msg.type === 'document') {
    html = `<a href="${msg.fileUrl}" download="${msg.fileName}">📄 ${msg.fileName}</a>`
  }

  document.getElementById('chat-box').innerHTML += html
}
```

---

### 3. How do we check if someone is typing?

**Upstash Redis** is used exclusively for this feature. Typing state is temporary and should never be stored in a permanent database.

**How it works:**

1. When the user types, the frontend emits a `typing` event via Socket.io.
2. The server sets a Redis key with a 5-second TTL.
3. The server broadcasts a `user-typing` event to all other users in the room.
4. If no new `typing` event arrives within 5 seconds, the Redis key auto-expires and the frontend clears the typing indicator using a `setTimeout`.

**Server-side:**

```javascript
const typing_ttl = 5;

export const typingKeys = {
    // called when user starts typing
    setTyping: async (roomId: string, userId: string, username: string) => {
        const key = `typing:${roomId}:${userId}`;
        await redis.setex(key, typing_ttl, username);
    },
    // called when user stops typing
    clearTyping: async (roomId: string, userId: string) => {
        const key = `typing:${roomId}:${userId}`;
        await redis.del(key);
    },
    // get all users currently typing in a room
    getTypingUsers: async (roomId: string): Promise<string[]> => {
        const keys = await redis.keys(`typing:${roomId}:*`);
        if (keys.length === 0) return [];
        const usernames = await redis.mget(...keys);
        return usernames.filter((u): u is string => u !== null);
    }
}

```

**Client-side:**

```javascript
function onTyping() {
    if (!socket || !currentRoomId) return;
    socket.emit("typing:start", { roomId: currentRoomId });
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(stopTyping, 5000);
  }

  function stopTyping() {
    if (!socket || !currentRoomId) return;
    socket.emit("typing:stop", { roomId: currentRoomId });
  }
```

**Why Redis and not just Socket.io?**

Socket.io alone could relay typing events but has no concept of state or expiry. If a user's browser crashes mid-typing, the `stop-typing` event is never emitted and everyone else sees "X is typing..." forever. Redis TTL solves this — the key auto-expires after 2 seconds regardless of what the client does.

---

### 4. How can we separate Admin, Read, or Write members in a group?

Roles are stored in the `room_members` table in PostgreSQL with a `role` column supporting three values: `admin`, `write`, and `read`.

**Role definitions:**

| Role | Permissions |
|---|---|
| `admin` | Send messages, add/remove members, change roles, delete room |
| `write` | Send messages, view messages |
| `read` | View messages only, cannot send |

**Role enforcement on the server (Socket.io):**

```javascript
socket.on("message:send", async (payload: SendMessagePaylod) => {
            try {
                const membership = await getMembership(socket.data.userId, payload.roomId);

                if (!membership || membership.role === "READ") {
                    socket.emit("error", {
                        message: "You do not have permission to send messages",
                    });
                    return;
                }

                if (payload.type === "TEXT" && !payload.content?.trim()) {
                    socket.emit("error", { message: "Text message cannot be empty" });
                    return;
                }

                if (payload.type !== "TEXT" && !payload.fileUrl) {
                    socket.emit("error", { message: "File URL is required for media messages" });
                    return;
                }

                const message = await prisma.message.create({
                    data: {
                        type: payload.type,
                        content: payload.content ?? null,
                        fileUrl: payload.fileUrl ?? null,
                        fileName: payload.fileName ?? null,
                        fileMimeType: payload.fileName ?? null,
                        fileSizeBytes: payload.fileSizeBytes ?? null,
                        senderId: socket.data.userId,
                        roomId: payload.roomId
                    },
                    include: {
                        sender: {
                            select: {
                                id: true,
                                username: true,
                                avatarURL: true,
                            }
                        }
                    }
                });
                io.to(payload.roomId).emit("message:new", {
                    id: message.id,
                    roomId: message.roomId,
                    type: message.type,
                    content: message.content,
                    fileUrl: message.fileUrl,
                    fileName: message.fileName,
                    fileSizeBytes: message.fileSizeBytes,
                    createdAt: message.createdAt,
                    sender: message.sender
                })

                await typingKeys.clearTyping(payload.roomId, socket.data.userId);
                await broadcastTyping(io, payload.roomId, socket.id);

            } catch (error) {
                console.error("message:send error", error);
                socket.emit("error", { message: "Failed to send message" });
            }
        });
```

**Role enforcement via tRPC (for admin actions):**

```javascript
// tRPC procedure to add a member
addMember: protectedProcedure.input(z.object({
        roomId: z.string(),
        userId: z.string(),
        role: z.enum(["ADMIN", "READ", "WRITE"]).default("WRITE"),
    })).mutation(async ({ ctx, input }) => {

        await checkRoomRole(ctx.prisma, ctx.user.userId, input.roomId, "ADMIN");

        const existing = await ctx.prisma.roomMember.findUnique({
            where: {
                userId_roomId: {
                    userId: input.userId,
                    roomId: input.roomId,
                }
            }
        });

        if (existing) {
            throw new TRPCError({
                code: "CONFLICT",
                message: "User is already a member"
            })
        }
        return ctx.prisma.roomMember.create({
            data: {
                userId: input.userId,
                roomId: input.roomId,
                role: input.role
            }
        });
    }),
```

**Assigning roles when creating a room:**

```javascript
// Room creator automatically becomes admin
create: protectedProcedure.input(z.object({
        name: z.string().min(1).max(100),
        description: z.string().max(500).optional()
    })).mutation(async ({ ctx, input }) => {
        const room = ctx.prisma.room.create({
            data: {
                name: input.name,
                description: input.description,
                members: {
                    create: {
                        userId: ctx.user.userId,
                        role: "ADMIN"
                    },
                },
            },
            include: { members: true }
        });

        return room;
    }),
```

**Important:** Role enforcement always happens on the **server side**. The frontend may hide UI elements (e.g., hide the send button for `read` members) but this is only cosmetic — the real permission check is done in the Socket.io event handler and tRPC procedures to prevent any bypass.

---

## 🔑 Frontend State Management (Plain HTML)

Since the frontend uses plain HTML/JS (no React or Vue), state is managed manually. A critical issue to handle is **clearing the previous user's data when a new user logs in without a page refresh**.

```javascript
function onLogin(newUser, token) {
  // 1. Clear previous user's UI
  document.getElementById('chat-box').innerHTML = ''
  document.getElementById('user-list').innerHTML = ''
  document.getElementById('room-list').innerHTML = ''

  // 2. Clear old storage
  localStorage.clear()

  // 3. Save new user's session
  localStorage.setItem('token', token)
  localStorage.setItem('user', JSON.stringify(newUser))

  // 4. Load new user's data
  loadRooms(token)
  loadUsers(token)
}

function onLogout() {
  localStorage.removeItem('token')
  localStorage.removeItem('user')
  document.getElementById('chat-box').innerHTML = ''
  socket.disconnect()
}
```

---

## 🚀 Getting Started

```bash
# Clone the repository
git clone https://github.com/your-username/chat-app.git


# Install dependencies
npm install

# Set up environment variables
cp .env.example .env
# Fill in: DATABASE_URL, REDIS_URL, CLOUDINARY credentials
The enviornment variables are private to the user.

# Run the server
npm run dev
```

### Environment Variables

```env
DATABASE_URL=postgresql://...        # NeonDB connection string
REDIS_URL=redis://...                # Upstash Redis URL
CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...
PORT=3000
JWT_SECRET=your_jwt_secret
```

---

## 📁 Project Structure

```
chat-app/
├── server/
│   ├── index.js            # Express + Socket.io setup
│   ├── trpc/
│   │   ├── router.js       # tRPC router (auth, rooms, messages)
│   │   └── context.js      # tRPC context (JWT auth)
│   ├── db/
│   │   └── index.js        # NeonDB PostgreSQL client
│   ├── redis/
│   │   └── index.js        # Upstash Redis client
│   └── socket/
│       └── events.js       # Socket.io event handlers
├── client/
│   ├── index.html          # Main HTML file
│   ├── app.js              # Frontend JS logic
│   └── style.css           # Styles
└── README.md
```

---

## 👤 Author

Built as part of a backend-focused chat system assessment.
