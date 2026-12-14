import { Server } from "socket.io";
import { Server as HttpServer } from "http";

class SocketService {
  private io: Server | null = null;

  /**
   * Initializes Socket.io with the given HTTP server.
   */
  public init(server: HttpServer) {
    this.io = new Server(server, {
      cors: {
        origin: "*", // Adjust this in production
        methods: ["GET", "POST"]
      }
    });

    this.io.on("connection", (socket) => {
      const count = this.io?.sockets.sockets.size ?? 0;
      console.log(`[Socket] Client connected: ${socket.id} (total active: ${count})`);

      socket.on("disconnect", (reason) => {
        const remaining = this.io?.sockets.sockets.size ?? 0;
        console.log(`[Socket] Client disconnected: ${socket.id} (reason: ${reason}, remaining: ${remaining})`);
      });
    });

    console.log("[Socket] Service initialized.");
    return this.io;
  }

  /**
   * Emits an event to all connected clients.
   */
  public emit<T = unknown>(event: string, data: T) {
    if (this.io) {
      const count = this.io.sockets.sockets.size;
      console.log(`[Socket] Emitting event "${event}" to ${count} client(s)`, data);
      this.io.emit(event, data);
    } else {
      console.warn(`[Socket] Cannot emit event "${event}". Service not initialized.`);
    }
  }

  /**
   * Returns the io instance.
   */
  public getIO(): Server {
    if (!this.io) {
      throw new Error("Socket.io not initialized. Call init() first.");
    }
    return this.io;
  }
}

export const socketService = new SocketService();
