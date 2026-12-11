export type SignalMessage =
  | { type: 'ROOM_CREATED'; code: string }
  | { type: 'ROOM_JOINED'; code: string }
  | { type: 'PEER_JOINED' }
  | { type: 'PEER_LEFT' }
  | { type: 'OFFER'; sdp: RTCSessionDescriptionInit }
  | { type: 'ANSWER'; sdp: RTCSessionDescriptionInit }
  | { type: 'ICE_CANDIDATE'; candidate: RTCIceCandidateInit }
  | { type: 'ERROR'; message: string };

export class SignalingClient {
  private ws: WebSocket | null = null;
  private url: string;

  constructor(url?: string) {
    this.url =
      url ||
      import.meta.env.VITE_SIGNALING_URL ||
      (typeof window !== 'undefined' && window.location.hostname === 'localhost'
        ? 'ws://localhost:8080'
        : '');
  }

  public isConfigured(): boolean {
    return Boolean(this.url);
  }

  public connect(
    onMessage: (msg: SignalMessage) => void,
    onError: (err: string) => void
  ): Promise<void> {
    if (!this.url) {
      return Promise.reject(new Error('Signaling server URL is not configured.'));
    }

    return new Promise((resolve, reject) => {
      try {
        const ws = new WebSocket(this.url);
        this.ws = ws;

        const timeout = setTimeout(() => {
          ws.close();
          reject(new Error('Signaling server timed out.'));
        }, 4000);

        ws.onopen = () => {
          clearTimeout(timeout);
          resolve();
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data) as SignalMessage;
            onMessage(msg);
          } catch {
            // Ignore malformed messages
          }
        };

        ws.onerror = () => {
          clearTimeout(timeout);
          const msg = 'Could not reach signaling server.';
          onError(msg);
          reject(new Error(msg));
        };
      } catch (err) {
        reject(err);
      }
    });
  }

  public send(payload: object) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public close() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
