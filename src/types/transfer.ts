export interface FileMetadata {
  id: string;
  name: string;
  size: number;
  type: string;
  sha256?: string;
}

export type TransferStatus =
  | 'queued'
  | 'pending_approval'
  | 'transferring'
  | 'verifying'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'error';

export interface TransferItem {
  id: string;
  direction: 'send' | 'receive';
  file?: File;
  meta: FileMetadata;
  status: TransferStatus;
  bytesTransferred: number;
  speedBps: number;
  etaSeconds: number | null;
  checksumMatch?: boolean;
  downloadUrl?: string;
  error?: string;
}

export type PeerConnectionState =
  | 'disconnected'
  | 'creating_offer'
  | 'waiting_for_answer'
  | 'connecting'
  | 'connected'
  | 'error';

export type ControlMessage =
  | { type: 'TRANSFER_REQUEST'; files: FileMetadata[] }
  | { type: 'TRANSFER_RESPONSE'; accepted: boolean }
  | { type: 'FILE_START'; fileId: string; sha256: string }
  | { type: 'FILE_END'; fileId: string; sha256: string }
  | { type: 'FILE_VERIFIED'; fileId: string; ok: boolean }
  | { type: 'TRANSFER_CANCEL'; reason?: string }
  | { type: 'PEER_INFO'; deviceName: string };
