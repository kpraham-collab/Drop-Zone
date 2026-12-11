import LZString from 'lz-string';
import type { ControlMessage, FileMetadata, PeerConnectionState } from '../types/transfer';
import { computeSha256, getDeviceLabel } from '../utils/crypto';

const CHUNK_SIZE = 64 * 1024; // 64 KB — safe across Safari, Chrome, Edge
const MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MB backpressure ceiling
const BUFFERED_LOW_THRESHOLD = 512 * 1024; // 512 KB resume threshold
const ICE_GATHER_TIMEOUT_MS = 2500; // Don't hang if STUN is unreachable (offline hotspot)

export interface PeerCallbacks {
  onStateChange: (state: PeerConnectionState, error?: string) => void;
  onRemoteDevice: (deviceName: string) => void;
  onIncomingRequest: (files: FileMetadata[]) => void;
  onTransferResponse: (accepted: boolean) => void;
  onFileProgress: (
    fileId: string,
    bytesTransferred: number,
    speedBps: number,
    etaSeconds: number | null
  ) => void;
  onFileStatus: (
    fileId: string,
    status: 'transferring' | 'verifying' | 'completed' | 'cancelled' | 'error',
    extra?: { checksumMatch?: boolean; downloadUrl?: string; error?: string }
  ) => void;
  onTransferCancelled: (reason?: string) => void;
}

interface SignalPayload {
  type: RTCSdpType;
  sdp: string;
}

export class DropZonePeer {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private callbacks: PeerCallbacks;
  private state: PeerConnectionState = 'disconnected';
  private cancelRequested = false;

  // Receiver state
  private activeReceiveFileId: string | null = null;
  private activeReceiveChunks: ArrayBuffer[] = [];
  private activeReceiveBytes = 0;
  private activeReceiveMeta: Map<string, FileMetadata> = new Map();
  private receiveStartTime = 0;
  private lastProgressUpdate = 0;

  constructor(callbacks: PeerCallbacks) {
    this.callbacks = callbacks;
  }

  private setState(state: PeerConnectionState, error?: string) {
    this.state = state;
    this.callbacks.onStateChange(state, error);
  }

  private createPeerConnection(useStun = true): RTCPeerConnection {
    const config: RTCConfiguration = {
      iceServers: useStun ? [{ urls: 'stun:stun.l.google.com:19302' }] : [],
    };
    const pc = new RTCPeerConnection(config);

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
        if (this.state === 'connected') {
          this.setState('error', 'Peer connection lost. Check your network or reconnect.');
        }
      }
    };

    pc.ondatachannel = (event) => {
      this.setupDataChannel(event.channel);
    };

    return pc;
  }

  private setupDataChannel(channel: RTCDataChannel) {
    this.dc = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = BUFFERED_LOW_THRESHOLD;

    channel.onopen = () => {
      this.setState('connected');
      this.sendControl({ type: 'PEER_INFO', deviceName: getDeviceLabel() });
    };

    channel.onclose = () => {
      if (this.state === 'connected') {
        this.setState('disconnected');
      }
    };

    channel.onerror = () => {
      this.setState('error', 'DataChannel error occurred.');
    };

    channel.onmessage = async (event) => {
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data) as ControlMessage;
          await this.handleControlMessage(msg);
        } catch {
          // Ignore malformed control frames
        }
      } else if (event.data instanceof ArrayBuffer) {
        this.handleBinaryChunk(event.data);
      }
    };
  }

  private async waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
    if (pc.iceGatheringState === 'complete') return;

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        pc.removeEventListener('icegatheringstatechange', onStateChange);
        resolve();
      }, ICE_GATHER_TIMEOUT_MS);

      const onStateChange = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timeout);
          pc.removeEventListener('icegatheringstatechange', onStateChange);
          resolve();
        }
      };

      pc.addEventListener('icegatheringstatechange', onStateChange);
    });
  }

  public async createOfferCode(useStun = true): Promise<string> {
    this.disconnect();
    this.setState('creating_offer');

    const pc = this.createPeerConnection(useStun);
    this.pc = pc;

    const dc = pc.createDataChannel('dropzone', { ordered: true });
    this.setupDataChannel(dc);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.waitForIceGathering(pc);

    if (!pc.localDescription) {
      throw new Error('Failed to generate local offer.');
    }

    const payload: SignalPayload = {
      type: pc.localDescription.type,
      sdp: pc.localDescription.sdp,
    };

    this.setState('waiting_for_answer');
    return 'DZ1:' + LZString.compressToEncodedURIComponent(JSON.stringify(payload));
  }

  public async acceptOfferAndCreateAnswer(offerCode: string, useStun = true): Promise<string> {
    this.disconnect();
    this.setState('connecting');

    const payload = this.decodeSignal(offerCode);
    if (payload.type !== 'offer') {
      throw new Error('Invalid pairing code: expected an Offer.');
    }

    const pc = this.createPeerConnection(useStun);
    this.pc = pc;

    await pc.setRemoteDescription(new RTCSessionDescription(payload));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.waitForIceGathering(pc);

    if (!pc.localDescription) {
      throw new Error('Failed to generate answer.');
    }

    const answerPayload: SignalPayload = {
      type: pc.localDescription.type,
      sdp: pc.localDescription.sdp,
    };

    return 'DZ1:' + LZString.compressToEncodedURIComponent(JSON.stringify(answerPayload));
  }

  public async acceptAnswerCode(answerCode: string): Promise<void> {
    if (!this.pc) {
      throw new Error('No active offer session.');
    }
    this.setState('connecting');
    const payload = this.decodeSignal(answerCode);
    if (payload.type !== 'answer') {
      throw new Error('Invalid pairing code: expected an Answer.');
    }
    await this.pc.setRemoteDescription(new RTCSessionDescription(payload));
  }

  public async startTrickleOffer(
    onIceCandidate: (candidate: RTCIceCandidateInit) => void,
    useStun = true
  ): Promise<RTCSessionDescriptionInit> {
    this.disconnect();
    this.setState('creating_offer');
    const pc = this.createPeerConnection(useStun);
    this.pc = pc;
    pc.onicecandidate = (e) => {
      if (e.candidate) onIceCandidate(e.candidate.toJSON());
    };
    const dc = pc.createDataChannel('dropzone', { ordered: true });
    this.setupDataChannel(dc);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.setState('waiting_for_answer');
    return offer;
  }

  public async acceptTrickleOffer(
    offer: RTCSessionDescriptionInit,
    onIceCandidate: (candidate: RTCIceCandidateInit) => void,
    useStun = true
  ): Promise<RTCSessionDescriptionInit> {
    this.disconnect();
    this.setState('connecting');
    const pc = this.createPeerConnection(useStun);
    this.pc = pc;
    pc.onicecandidate = (e) => {
      if (e.candidate) onIceCandidate(e.candidate.toJSON());
    };
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return answer;
  }

  public async acceptTrickleAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    if (!this.pc) return;
    this.setState('connecting');
    await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
  }

  public async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.pc) return;
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // Ignore late/duplicate ICE candidates
    }
  }

  private decodeSignal(code: string): SignalPayload {
    const trimmed = code.trim();
    if (!trimmed.startsWith('DZ1:')) {
      throw new Error('Unrecognized pairing code format.');
    }
    const json = LZString.decompressFromEncodedURIComponent(trimmed.slice(4));
    if (!json) {
      throw new Error('Corrupted pairing code.');
    }
    const parsed = JSON.parse(json) as SignalPayload;
    if (!parsed.sdp || !parsed.type) {
      throw new Error('Incomplete pairing code.');
    }
    return parsed;
  }

  private sendControl(msg: ControlMessage) {
    if (this.dc && this.dc.readyState === 'open') {
      this.dc.send(JSON.stringify(msg));
    }
  }

  public requestTransfer(files: FileMetadata[]) {
    this.sendControl({ type: 'TRANSFER_REQUEST', files });
  }

  public respondToTransfer(accepted: boolean, files: FileMetadata[]) {
    if (accepted) {
      this.activeReceiveMeta.clear();
      for (const f of files) {
        this.activeReceiveMeta.set(f.id, f);
      }
    }
    this.sendControl({ type: 'TRANSFER_RESPONSE', accepted });
  }

  public cancelTransfer(reason = 'Cancelled by user') {
    this.cancelRequested = true;
    this.sendControl({ type: 'TRANSFER_CANCEL', reason });
  }

  public async sendFiles(files: { id: string; file: File }[]): Promise<void> {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new Error('Peer is not connected.');
    }
    this.cancelRequested = false;

    for (const { id, file } of files) {
      if (this.cancelRequested) {
        this.callbacks.onFileStatus(id, 'cancelled');
        continue;
      }

      try {
        this.callbacks.onFileStatus(id, 'transferring');
        const sha256 = await computeSha256(file);
        this.sendControl({ type: 'FILE_START', fileId: id, sha256 });

        const startTime = performance.now();
        let offset = 0;
        let lastUiUpdate = 0;

        while (offset < file.size) {
          if (this.cancelRequested) {
            this.callbacks.onFileStatus(id, 'cancelled');
            break;
          }

          if (this.dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
            await this.waitForBufferLow();
          }

          const end = Math.min(offset + CHUNK_SIZE, file.size);
          const slice = await file.slice(offset, end).arrayBuffer();
          this.dc.send(slice);
          offset = end;

          const now = performance.now();
          if (now - lastUiUpdate > 80 || offset === file.size) {
            lastUiUpdate = now;
            const elapsedSec = Math.max((now - startTime) / 1000, 0.001);
            const speedBps = offset / elapsedSec;
            const remainingBytes = file.size - offset;
            const etaSeconds = speedBps > 0 ? remainingBytes / speedBps : null;
            this.callbacks.onFileProgress(id, offset, speedBps, etaSeconds);
          }
        }

        if (!this.cancelRequested) {
          this.sendControl({ type: 'FILE_END', fileId: id, sha256 });
          this.callbacks.onFileStatus(id, 'verifying');
        }
      } catch (err) {
        this.callbacks.onFileStatus(id, 'error', {
          error: err instanceof Error ? err.message : 'Failed to send file.',
        });
      }
    }
  }

  private waitForBufferLow(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.dc || this.dc.bufferedAmount <= BUFFERED_LOW_THRESHOLD) {
        resolve();
        return;
      }
      const onLow = () => {
        this.dc?.removeEventListener('bufferedamountlow', onLow);
        resolve();
      };
      this.dc.addEventListener('bufferedamountlow', onLow);
    });
  }

  private async handleControlMessage(msg: ControlMessage) {
    switch (msg.type) {
      case 'PEER_INFO':
        this.callbacks.onRemoteDevice(msg.deviceName);
        break;
      case 'TRANSFER_REQUEST':
        this.callbacks.onIncomingRequest(msg.files);
        break;
      case 'TRANSFER_RESPONSE':
        this.callbacks.onTransferResponse(msg.accepted);
        break;
      case 'FILE_START':
        this.activeReceiveFileId = msg.fileId;
        this.activeReceiveChunks = [];
        this.activeReceiveBytes = 0;
        this.receiveStartTime = performance.now();
        this.lastProgressUpdate = 0;
        this.callbacks.onFileStatus(msg.fileId, 'transferring');
        break;
      case 'FILE_END': {
        const fileId = msg.fileId;
        this.callbacks.onFileStatus(fileId, 'verifying');
        const meta = this.activeReceiveMeta.get(fileId);
        const blob = new Blob(this.activeReceiveChunks, {
          type: meta?.type || 'application/octet-stream',
        });
        this.activeReceiveChunks = [];
        this.activeReceiveFileId = null;

        try {
          const actualHash = await computeSha256(blob);
          const ok = actualHash === msg.sha256;
          const downloadUrl = URL.createObjectURL(blob);
          this.sendControl({ type: 'FILE_VERIFIED', fileId, ok });
          this.callbacks.onFileStatus(fileId, 'completed', {
            checksumMatch: ok,
            downloadUrl,
          });
        } catch (err) {
          const downloadUrl = URL.createObjectURL(blob);
          this.sendControl({ type: 'FILE_VERIFIED', fileId, ok: false });
          this.callbacks.onFileStatus(fileId, 'completed', {
            checksumMatch: false,
            downloadUrl,
            error: err instanceof Error ? err.message : 'Checksum verification failed',
          });
        }
        break;
      }
      case 'FILE_VERIFIED':
        this.callbacks.onFileStatus(msg.fileId, 'completed', {
          checksumMatch: msg.ok,
        });
        break;
      case 'TRANSFER_CANCEL':
        this.cancelRequested = true;
        this.activeReceiveChunks = [];
        this.activeReceiveFileId = null;
        this.callbacks.onTransferCancelled(msg.reason);
        break;
    }
  }

  private handleBinaryChunk(chunk: ArrayBuffer) {
    if (!this.activeReceiveFileId) return;
    this.activeReceiveChunks.push(chunk);
    this.activeReceiveBytes += chunk.byteLength;

    const meta = this.activeReceiveMeta.get(this.activeReceiveFileId);
    const totalSize = meta?.size || this.activeReceiveBytes;
    const now = performance.now();

    if (now - this.lastProgressUpdate > 80 || this.activeReceiveBytes >= totalSize) {
      this.lastProgressUpdate = now;
      const elapsedSec = Math.max((now - this.receiveStartTime) / 1000, 0.001);
      const speedBps = this.activeReceiveBytes / elapsedSec;
      const remaining = Math.max(totalSize - this.activeReceiveBytes, 0);
      const etaSeconds = speedBps > 0 ? remaining / speedBps : null;
      this.callbacks.onFileProgress(
        this.activeReceiveFileId,
        this.activeReceiveBytes,
        speedBps,
        etaSeconds
      );
    }
  }

  public disconnect() {
    if (this.dc) {
      this.dc.close();
      this.dc = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    this.activeReceiveChunks = [];
    this.activeReceiveFileId = null;
    this.setState('disconnected');
  }
}
