import { REALTIME_CONFIG } from "../constants";
import { AudioEngine, type AudioStartResult } from "./audio";
import {
  REALTIME_EVENTS,
  type CoachingUpdate,
  type RealtimeInboundMessage,
} from "./event";
import {
  useInterviewStore,
  type AnswerStyle,
  type QuestionKind,
} from "../../features/interview/store";

export type RealtimeHandlers = {
  onTranscript: (
    text: string,
    isFinal: boolean,
    meta?: {
      speakerName?: string;
      speakerType?: "USER" | "PARTICIPANT" | "AI";
      triggerAi?: boolean;
    },
  ) => void;
  onAiToken: (token: string) => void;
  onAiStart: (questionKind: QuestionKind | null) => void;
  onAiEnd: () => void;
  onCoaching: (update: CoachingUpdate) => void;
  onStatus: (message: string) => void;
  onError: (message: string) => void;
  onConnectionChange: (connected: boolean) => void;
  /** The session is over and will not reconnect. Not called by disconnect(). */
  onClosed: () => void;
};

const CONNECT_TIMEOUT_MS = 8000;
const MAX_RECONNECT_ATTEMPTS = 5;
const MAX_RECONNECT_DELAY_MS = 4000;

// Closes that the server means: session ended (1000), replaced by a newer
// connection (4000), not signed in (4401), session rejected (4403).
const FINAL_CLOSE_CODES = new Set([1000, 4000, 4401, 4403]);

export class RealtimeClient {
  private socket: WebSocket | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private finished = false;

  constructor(
    private readonly sessionId: string,
    private readonly handlers: RealtimeHandlers,
    /** May already be capturing, after the audio check. */
    private readonly audioEngine = new AudioEngine(),
  ) {}

  /** Resolves once the server has accepted the session. */
  connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let wsUrl: string = REALTIME_CONFIG.WS_URL;
      const token = localStorage.getItem("authToken");
      if (token) {
        const sep = wsUrl.includes("?") ? "&" : "?";
        wsUrl = `${wsUrl}${sep}token=${encodeURIComponent(token)}`;
      }

      const socket = new WebSocket(wsUrl);
      socket.binaryType = "arraybuffer";
      this.socket = socket;

      let accepted = false;
      let serverError: string | null = null;

      const timeout = window.setTimeout(() => {
        serverError = "Realtime connection timed out.";
        socket.close();
      }, CONNECT_TIMEOUT_MS);

      socket.onopen = () => {
        const { sessionMode, micTriggersAi, answerStyle } =
          useInterviewStore.getState();
        this.sendTo(socket, REALTIME_EVENTS.session.start, {
          mode: sessionMode,
          micTriggersAi,
          answerStyle,
        });
      };

      socket.onmessage = (message) => {
        if (typeof message.data !== "string" || this.finished) return;

        const inbound = JSON.parse(message.data) as RealtimeInboundMessage;

        if (inbound.event === REALTIME_EVENTS.connection.connected) {
          window.clearTimeout(timeout);
          accepted = true;
          this.reconnectAttempts = 0;
          this.handlers.onConnectionChange(true);
          this.handlers.onStatus("Listening");
          resolve();
          return;
        }
        if (inbound.event === REALTIME_EVENTS.connection.error) {
          serverError = inbound.payload?.message ?? "Realtime connection failed.";
          this.handlers.onError(serverError);
          return;
        }
        this.handleSessionEvent(inbound);
      };

      // Runs after every kind of failure, so `onerror` needs no handler.
      socket.onclose = (event) => {
        window.clearTimeout(timeout);
        reject(new Error(serverError ?? "Realtime connection failed."));

        if (this.finished || this.socket !== socket) return;
        this.socket = null;
        this.handlers.onConnectionChange(false);
        if (useInterviewStore.getState().isAiResponding) {
          this.handlers.onAiEnd();
        }

        const isFinal = FINAL_CLOSE_CODES.has(event.code);
        const isReconnecting = this.reconnectAttempts > 0;
        // The caller of the first connect() handles its rejection itself.
        if (!accepted && !isReconnecting) return;

        if (isFinal) this.finish();
        else this.scheduleReconnect();
      };
    });
  }

  private handleSessionEvent({ event, payload }: RealtimeInboundMessage) {
    const { handlers } = this;

    switch (event) {
      case REALTIME_EVENTS.transcript.partial:
      case REALTIME_EVENTS.transcript.final: {
        const isFinal = event === REALTIME_EVENTS.transcript.final;
        handlers.onTranscript(payload?.text ?? "", isFinal, {
          speakerName: payload?.speakerName,
          speakerType: payload?.speakerType,
          triggerAi: payload?.triggerAi,
        });
        if (isFinal && payload?.triggerAi) handlers.onStatus("Thinking");
        break;
      }
      case REALTIME_EVENTS.coaching.update:
        if (payload?.coaching) handlers.onCoaching(payload.coaching);
        break;
      case REALTIME_EVENTS.ai.start:
        handlers.onAiStart(payload?.questionKind ?? null);
        handlers.onStatus("Answering");
        break;
      case REALTIME_EVENTS.ai.token:
        handlers.onAiToken(payload?.token ?? "");
        break;
      case REALTIME_EVENTS.ai.end:
      case REALTIME_EVENTS.ai.interrupt:
        handlers.onAiEnd();
        handlers.onStatus("Listening");
        break;
      case REALTIME_EVENTS.ai.error:
        handlers.onAiEnd();
        handlers.onStatus("Error");
        handlers.onError(payload?.message ?? "AI response failed.");
        break;
      case REALTIME_EVENTS.session.end:
        this.finish();
        break;
    }
  }

  /**
   * Audio capture keeps running while reconnecting: chunks are dropped until
   * the new socket is open. Restarting it would show the screen-share prompt
   * again, which browsers reject without a user gesture.
   */
  private scheduleReconnect() {
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.handlers.onError("Connection lost. Please restart your session.");
      this.finish();
      return;
    }

    const delay = Math.min(
      1000 * 2 ** this.reconnectAttempts,
      MAX_RECONNECT_DELAY_MS,
    );
    this.reconnectAttempts += 1;
    this.handlers.onStatus("Reconnecting");

    this.reconnectTimer = window.setTimeout(() => {
      // A failed attempt schedules the next one from its close handler.
      this.connect().catch((err) => {
        console.warn("Reconnection attempt failed:", err);
      });
    }, delay);
  }

  async startStreaming(): Promise<AudioStartResult> {
    if (this.finished) {
      throw new Error("Realtime session has ended.");
    }

    const result = await this.audioEngine.start((chunk) => {
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send(chunk);
      }
    });

    useInterviewStore.getState().setHasSystemAudio(result.hasSystemAudio);
    return result;
  }

  /** Ends the session and releases the socket, microphone and screen share. */
  disconnect(): void {
    this.shutDown();
  }

  private finish() {
    if (this.finished) return;
    this.shutDown();
    this.handlers.onStatus("Disconnected");
    this.handlers.onClosed();
  }

  private shutDown() {
    this.finished = true;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.audioEngine.stop();
    this.send(REALTIME_EVENTS.session.end);
    this.socket?.close();
    this.socket = null;
  }

  updateMode(mode: "interview" | "meeting"): void {
    this.send(REALTIME_EVENTS.session.updateMode, { mode });
  }

  updateConfig(config: {
    micTriggersAi?: boolean;
    answerStyle?: AnswerStyle;
  }): void {
    this.send(REALTIME_EVENTS.session.updateConfig, config);
  }

  sendManualPrompt(text: string): void {
    this.send(REALTIME_EVENTS.ai.prompt, { text });
  }

  private send(event: string, payload: Record<string, unknown> = {}) {
    if (this.socket) this.sendTo(this.socket, event, payload);
  }

  private sendTo(
    socket: WebSocket,
    event: string,
    payload: Record<string, unknown>,
  ) {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(
      JSON.stringify({
        event,
        payload: { sessionId: this.sessionId, ...payload },
      }),
    );
  }
}
