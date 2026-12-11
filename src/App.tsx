import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  File as FileIcon,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Upload,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { QrScanner } from './components/QrScanner';
import { DropZonePeer } from './services/webrtc';
import { SignalingClient, type SignalMessage } from './services/signaling';
import type { FileMetadata, PeerConnectionState, TransferItem } from './types/transfer';
import { formatBytes, formatEta, formatSpeed } from './utils/crypto';

type Mode = 'home' | 'send' | 'receive';

export function App() {
  const [dark, setDark] = useState(() => {
    if (typeof window !== 'undefined') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return true;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const [mode, setMode] = useState<Mode>('home');
  const [connectionMode, setConnectionMode] = useState<'hotspot' | 'stun'>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'hotspot' : 'stun'
  );
  const [connState, setConnState] = useState<PeerConnectionState>('disconnected');
  const [connError, setConnError] = useState<string | null>(null);
  const [remoteDevice, setRemoteDevice] = useState<string | null>(null);

  // Pairing codes & QR
  const [offerCode, setOfferCode] = useState('');
  const [answerCode, setAnswerCode] = useState('');
  const [inputCode, setInputCode] = useState('');
  const [roomCode, setRoomCode] = useState('');
  const [joinRoomInput, setJoinRoomInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [showScanner, setShowScanner] = useState(false);

  const signalingRef = useRef<SignalingClient | null>(null);

  // Transfers
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [incomingRequest, setIncomingRequest] = useState<FileMetadata[] | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const pendingSendFilesRef = useRef<{ id: string; file: File }[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const peerRef = useRef<DropZonePeer | null>(null);

  const updateTransfer = useCallback(
    (id: string, updater: (item: TransferItem) => TransferItem) => {
      setTransfers((prev) => prev.map((t) => (t.id === id ? updater(t) : t)));
    },
    []
  );

  useEffect(() => {
    const peer = new DropZonePeer({
      onStateChange: (state, error) => {
        setConnState(state);
        setConnError(error || null);
        if (state === 'disconnected') {
          setRemoteDevice(null);
        }
      },
      onRemoteDevice: (name) => {
        setRemoteDevice(name);
      },
      onIncomingRequest: (files) => {
        setIncomingRequest(files);
      },
      onTransferResponse: async (accepted) => {
        if (!accepted) {
          setTransfers((prev) =>
            prev.map((t) =>
              t.status === 'pending_approval' ? { ...t, status: 'rejected' } : t
            )
          );
          pendingSendFilesRef.current = [];
          return;
        }
        const filesToSend = pendingSendFilesRef.current;
        if (filesToSend.length > 0) {
          await peer.sendFiles(filesToSend);
          pendingSendFilesRef.current = [];
        }
      },
      onFileProgress: (fileId, bytesTransferred, speedBps, etaSeconds) => {
        updateTransfer(fileId, (t) => ({
          ...t,
          bytesTransferred,
          speedBps,
          etaSeconds,
        }));
      },
      onFileStatus: (fileId, status, extra) => {
        updateTransfer(fileId, (t) => ({
          ...t,
          status,
          checksumMatch: extra?.checksumMatch ?? t.checksumMatch,
          downloadUrl: extra?.downloadUrl ?? t.downloadUrl,
          error: extra?.error ?? t.error,
          bytesTransferred: status === 'completed' ? t.meta.size : t.bytesTransferred,
          etaSeconds: status === 'completed' ? 0 : t.etaSeconds,
        }));
      },
      onTransferCancelled: (reason) => {
        setIncomingRequest(null);
        setTransfers((prev) =>
          prev.map((t) =>
            t.status === 'transferring' || t.status === 'pending_approval'
              ? { ...t, status: 'cancelled', error: reason }
              : t
          )
        );
      },
    });

    peerRef.current = peer;
    return () => {
      peer.disconnect();
    };
  }, [updateTransfer]);

  const handleStartSend = async () => {
    setMode('send');
    setConnError(null);
    setOfferCode('');
    setAnswerCode('');
    setInputCode('');
    setRoomCode('');
    signalingRef.current?.close();

    if (connectionMode === 'stun') {
      const sig = new SignalingClient();
      if (sig.isConfigured()) {
        signalingRef.current = sig;
        try {
          await sig.connect(
            async (msg: SignalMessage) => {
              if (msg.type === 'ROOM_CREATED') {
                setRoomCode(msg.code);
              } else if (msg.type === 'PEER_JOINED') {
                const offer = await peerRef.current!.startTrickleOffer(
                  (candidate) => sig.send({ type: 'ICE_CANDIDATE', candidate }),
                  true
                );
                sig.send({ type: 'OFFER', sdp: offer });
              } else if (msg.type === 'ANSWER') {
                await peerRef.current!.acceptTrickleAnswer(msg.sdp);
              } else if (msg.type === 'ICE_CANDIDATE') {
                await peerRef.current!.addIceCandidate(msg.candidate);
              } else if (msg.type === 'ERROR') {
                setConnError(msg.message);
              }
            },
            () => {
              // Fallback to manual QR if signaling fails
            }
          );
          sig.send({ type: 'CREATE_ROOM' });
          return;
        } catch {
          sig.close();
          signalingRef.current = null;
        }
      }
    }

    try {
      const code = await peerRef.current!.createOfferCode(connectionMode === 'stun');
      setOfferCode(code);
    } catch (err) {
      setConnError(err instanceof Error ? err.message : 'Failed to create offer.');
    }
  };

  const handleStartReceive = () => {
    setMode('receive');
    setConnError(null);
    setOfferCode('');
    setAnswerCode('');
    setInputCode('');
    setRoomCode('');
    setJoinRoomInput('');
    signalingRef.current?.close();
  };

  const handleJoinRoom = async (codeOverride?: string) => {
    const code = (codeOverride ?? joinRoomInput).trim();
    if (!code) return;
    setConnError(null);
    const sig = new SignalingClient();
    signalingRef.current = sig;
    try {
      await sig.connect(
        async (msg: SignalMessage) => {
          if (msg.type === 'OFFER') {
            const answer = await peerRef.current!.acceptTrickleOffer(
              msg.sdp,
              (candidate) => sig.send({ type: 'ICE_CANDIDATE', candidate }),
              true
            );
            sig.send({ type: 'ANSWER', sdp: answer });
          } else if (msg.type === 'ICE_CANDIDATE') {
            await peerRef.current!.addIceCandidate(msg.candidate);
          } else if (msg.type === 'ERROR') {
            setConnError(msg.message);
          }
        },
        (err) => setConnError(err)
      );
      sig.send({ type: 'JOIN_ROOM', code });
    } catch (err) {
      setConnError(err instanceof Error ? err.message : 'Could not join room.');
    }
  };

  const handleAcceptOffer = async (codeOverride?: string) => {
    const code = (codeOverride ?? inputCode).trim();
    if (!code) return;
    setConnError(null);
    setShowScanner(false);
    try {
      const ans = await peerRef.current!.acceptOfferAndCreateAnswer(
        code,
        connectionMode === 'stun'
      );
      setAnswerCode(ans);
    } catch (err) {
      setConnError(err instanceof Error ? err.message : 'Invalid offer code.');
    }
  };

  const handleAcceptAnswer = async (codeOverride?: string) => {
    const code = (codeOverride ?? inputCode).trim();
    if (!code) return;
    setConnError(null);
    setShowScanner(false);
    try {
      await peerRef.current!.acceptAnswerCode(code);
    } catch (err) {
      setConnError(err instanceof Error ? err.message : 'Invalid answer code.');
    }
  };

  const handleCopy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDisconnect = () => {
    signalingRef.current?.close();
    signalingRef.current = null;
    peerRef.current?.disconnect();
    setOfferCode('');
    setAnswerCode('');
    setInputCode('');
    setRoomCode('');
    setJoinRoomInput('');
    setIncomingRequest(null);
    setMode('home');
  };

  const queueFilesToSend = (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0 || connState !== 'connected') return;

    const items: TransferItem[] = files.map((file) => {
      const id = crypto.randomUUID();
      return {
        id,
        direction: 'send',
        file,
        meta: {
          id,
          name: file.name,
          size: file.size,
          type: file.type || 'application/octet-stream',
        },
        status: 'pending_approval',
        bytesTransferred: 0,
        speedBps: 0,
        etaSeconds: null,
      };
    });

    pendingSendFilesRef.current = items.map((i) => ({ id: i.id, file: i.file! }));
    setTransfers((prev) => [...items, ...prev]);
    peerRef.current?.requestTransfer(items.map((i) => i.meta));
  };

  const handleRespondIncoming = (accepted: boolean) => {
    if (!incomingRequest) return;
    if (accepted) {
      const newItems: TransferItem[] = incomingRequest.map((meta) => ({
        id: meta.id,
        direction: 'receive',
        meta,
        status: 'queued',
        bytesTransferred: 0,
        speedBps: 0,
        etaSeconds: null,
      }));
      setTransfers((prev) => [...newItems, ...prev]);
    }
    peerRef.current?.respondToTransfer(accepted, incomingRequest);
    setIncomingRequest(null);
  };

  const handleCancelActive = () => {
    peerRef.current?.cancelTransfer('Cancelled by user');
    setTransfers((prev) =>
      prev.map((t) =>
        t.status === 'transferring' || t.status === 'pending_approval'
          ? { ...t, status: 'cancelled' }
          : t
      )
    );
  };

  const isTransferring = useMemo(
    () => transfers.some((t) => t.status === 'transferring' || t.status === 'pending_approval'),
    [transfers]
  );

  // Keep screen awake during active transfers (prevents iOS/Android WebRTC suspension)
  useEffect(() => {
    if (!isTransferring || !('wakeLock' in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    (navigator as Navigator & { wakeLock: { request: (type: 'screen') => Promise<WakeLockSentinel> } })
      .wakeLock.request('screen')
      .then((s) => {
        sentinel = s;
      })
      .catch(() => {});
    return () => {
      sentinel?.release().catch(() => {});
    };
  }, [isTransferring]);

  const isInsecureContext =
    typeof window !== 'undefined' && !window.isSecureContext;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-zinc-200 dark:border-zinc-800/80 bg-white/80 dark:bg-zinc-950/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
          <button
            onClick={() => (connState === 'connected' ? null : setMode('home'))}
            className="flex items-center gap-2.5 text-left group"
          >
            <div className="w-7 h-7 rounded-lg bg-zinc-900 dark:bg-white flex items-center justify-center">
              <ArrowUpFromLine className="w-3.5 h-3.5 text-white dark:text-zinc-900" />
            </div>
            <span className="font-semibold tracking-tight text-sm">DROPZONE</span>
          </button>

          <div className="flex items-center gap-3">
            {/* Connection Status Pill */}
            <div
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                connState === 'connected'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                  : connState === 'error'
                  ? 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20'
                  : 'bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800'
              }`}
            >
              {connState === 'connected' ? (
                <>
                  <Wifi className="w-3 h-3" />
                  <span>{remoteDevice || 'Connected (P2P)'}</span>
                </>
              ) : (
                <>
                  <WifiOff className="w-3 h-3" />
                  <span className="capitalize">{connState.replace('_', ' ')}</span>
                </>
              )}
            </div>

            <button
              onClick={() => setDark((d) => !d)}
              aria-label="Toggle theme"
              className="p-2 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8">
        {isInsecureContext && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-300 text-xs">
            <strong>HTTPS Required:</strong> Camera QR scanning and SHA-256 verification require HTTPS (or localhost) on iOS Safari and Android Chrome.
          </div>
        )}
        {/* Hero */}
        {mode === 'home' && connState !== 'connected' && (
          <section className="text-center space-y-6 py-6">
            <div className="space-y-2">
              <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight">
                DROPZONE
              </h1>
              <p className="text-zinc-500 dark:text-zinc-400 text-base sm:text-lg">
                Move anything. Anywhere.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 max-w-sm mx-auto pt-2">
              <button
                onClick={handleStartSend}
                className="flex flex-col items-center justify-center gap-2.5 p-6 rounded-2xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 hover:opacity-90 active:scale-[0.99] transition-all font-medium shadow-sm"
              >
                <ArrowUpFromLine className="w-6 h-6" />
                <span>SEND</span>
              </button>

              <button
                onClick={handleStartReceive}
                className="flex flex-col items-center justify-center gap-2.5 p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 active:scale-[0.99] transition-all font-medium shadow-sm"
              >
                <ArrowDownToLine className="w-6 h-6" />
                <span>RECEIVE</span>
              </button>
            </div>

            {/* Connection Mode Selector */}
            <div className="max-w-xl mx-auto space-y-3 pt-2">
              <div className="inline-flex p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                <button
                  onClick={() => setConnectionMode('hotspot')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    connectionMode === 'hotspot'
                      ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-sm'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Local Hotspot (Offline)
                </button>
                <button
                  onClick={() => setConnectionMode('stun')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    connectionMode === 'stun'
                      ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-sm'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Standard P2P (STUN)
                </button>
              </div>
            </div>

            {/* Status & Info */}
            <div className="grid sm:grid-cols-2 gap-3 text-left max-w-xl mx-auto pt-2">
              <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50">
                <div className="text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">
                  Connection Method
                </div>
                <div className="text-sm font-medium">
                  {connectionMode === 'hotspot'
                    ? 'Local Hotspot (Zero Internet)'
                    : 'Direct WebRTC P2P (STUN)'}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                  {connectionMode === 'hotspot'
                    ? 'Uses local host ICE candidates only. No STUN or internet required.'
                    : 'Encrypted DataChannel. Zero cloud storage.'}
                </p>
              </div>
              <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50">
                <div className="text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">
                  {connectionMode === 'hotspot' ? 'Hotspot Setup' : 'How it works'}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {connectionMode === 'hotspot' ? (
                    <>
                      1. Enable mobile hotspot on Device A.
                      <br />
                      2. Connect Device B to that hotspot.
                      <br />
                      3. Pair via QR code & transfer directly.
                    </>
                  ) : (
                    <>
                      1. Open DROPZONE on both devices.
                      <br />
                      2. Pair via QR code or pairing code.
                      <br />
                      3. Select files and transfer directly.
                    </>
                  )}
                </p>
              </div>
            </div>
          </section>
        )}

        {/* Pairing Panel (When not connected) */}
        {mode !== 'home' && connState !== 'connected' && (
          <section className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-6 space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <button
                  onClick={handleDisconnect}
                  aria-label="Back to home"
                  className="p-1.5 -ml-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div>
                  <h2 className="text-lg font-semibold">
                    {mode === 'send' ? 'Send Files — Pair Device' : 'Receive Files — Pair Device'}
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                    {mode === 'send'
                      ? 'Share your pairing code with the receiver, then paste their response.'
                      : 'Paste the sender’s pairing code to generate your response.'}
                  </p>
                </div>
              </div>
              <button
                onClick={handleDisconnect}
                className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 px-2.5 py-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
              >
                Cancel
              </button>
            </div>

            {connError && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs flex items-center justify-between gap-2">
                <span>{connError}</span>
                <button
                  onClick={mode === 'send' ? handleStartSend : handleStartReceive}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 font-medium shrink-0"
                >
                  <RefreshCw className="w-3 h-3" /> Retry
                </button>
              </div>
            )}

            {mode === 'send' && roomCode && (
              <div className="space-y-4 text-center py-2">
                <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Scan QR or enter 6-digit code
                </div>
                <div className="inline-block p-4 bg-white rounded-2xl border border-zinc-200 shadow-sm">
                  <QRCodeSVG
                    value={`${window.location.origin}/?pair=${roomCode}`}
                    size={260}
                    level="L"
                    marginSize={2}
                  />
                </div>
                <div className="text-4xl font-mono font-bold tracking-[0.25em] text-zinc-900 dark:text-white">
                  {roomCode}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Waiting for receiver… Transfer remains direct P2P.
                </p>
              </div>
            )}

            {mode === 'send' && !roomCode && (
              <div className="space-y-5">
                <div className="space-y-3">
                  <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    1. Have the receiver scan this QR or copy the code
                  </label>
                  {offerCode ? (
                    <div className="flex flex-col sm:flex-row items-center gap-4">
                      <div className="p-3 bg-white rounded-2xl border border-zinc-200 shrink-0">
                        <QRCodeSVG value={offerCode} size={260} level="L" marginSize={2} />
                      </div>
                      <div className="flex-1 w-full space-y-2">
                        <div className="flex gap-2">
                          <input
                            readOnly
                            value={offerCode}
                            className="flex-1 px-3 py-2 rounded-xl bg-zinc-100 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-xs font-mono truncate"
                          />
                          <button
                            onClick={() => handleCopy(offerCode)}
                            className="px-3.5 py-2 rounded-xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 text-xs font-medium flex items-center gap-1.5"
                          >
                            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            {copied ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                          Waiting for receiver’s answer…
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-zinc-500 py-4">Generating pairing QR…</div>
                  )}
                </div>

                <div className="space-y-2 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                      2. Scan or paste Receiver’s Answer
                    </label>
                    <button
                      onClick={() => setShowScanner((s) => !s)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:underline"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      {showScanner ? 'Hide Camera' : 'Scan Answer QR'}
                    </button>
                  </div>

                  {showScanner && (
                    <QrScanner
                      onScan={(text) => {
                        setInputCode(text);
                        handleAcceptAnswer(text);
                      }}
                      onClose={() => setShowScanner(false)}
                    />
                  )}

                  <div className="flex gap-2">
                    <input
                      value={inputCode}
                      onChange={(e) => setInputCode(e.target.value)}
                      placeholder="Paste DZ1:... answer code"
                      className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-zinc-900 dark:focus:ring-white"
                    />
                    <button
                      disabled={!inputCode.trim()}
                      onClick={() => handleAcceptAnswer()}
                      className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500 disabled:opacity-40"
                    >
                      Connect
                    </button>
                  </div>
                </div>
              </div>
            )}

            {mode === 'receive' && connectionMode === 'stun' && !answerCode && (
              <div className="space-y-2 pb-4 border-b border-zinc-100 dark:border-zinc-800">
                <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Quick Pair with 6-Digit Room Code
                </label>
                <div className="flex gap-2">
                  <input
                    value={joinRoomInput}
                    onChange={(e) => setJoinRoomInput(e.target.value)}
                    placeholder="Enter 6-digit code (e.g. 482910)"
                    maxLength={6}
                    className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-zinc-900 dark:focus:ring-white"
                  />
                  <button
                    disabled={joinRoomInput.trim().length < 6}
                    onClick={() => handleJoinRoom()}
                    className="px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 text-xs font-medium disabled:opacity-40"
                  >
                    Join
                  </button>
                </div>
              </div>
            )}

            {mode === 'receive' && (
              <div className="space-y-5">
                {!answerCode && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        1. Scan Sender’s QR or paste Offer Code
                      </label>
                      <button
                        onClick={() => setShowScanner((s) => !s)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:underline"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        {showScanner ? 'Hide Camera' : 'Scan Offer QR'}
                      </button>
                    </div>

                    {showScanner && (
                      <QrScanner
                        onScan={(text) => {
                          const match = text.match(/pair=(\d{6})/) || text.match(/^(\d{6})$/);
                          if (match) {
                            setJoinRoomInput(match[1]);
                            setShowScanner(false);
                            handleJoinRoom(match[1]);
                            return;
                          }
                          setInputCode(text);
                          handleAcceptOffer(text);
                        }}
                        onClose={() => setShowScanner(false)}
                      />
                    )}

                    <div className="flex gap-2">
                      <input
                        value={inputCode}
                        onChange={(e) => setInputCode(e.target.value)}
                        placeholder="Paste DZ1:... offer code"
                        className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-zinc-900 dark:focus:ring-white"
                      />
                      <button
                        disabled={!inputCode.trim()}
                        onClick={() => handleAcceptOffer()}
                        className="px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 text-xs font-medium disabled:opacity-40"
                      >
                        Generate Answer
                      </button>
                    </div>
                  </div>
                )}

                {answerCode && (
                  <div className="space-y-3">
                    <label className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                      2. Show this Answer QR to the Sender (or copy code)
                    </label>
                    <div className="flex flex-col sm:flex-row items-center gap-4">
                      <div className="p-3 bg-white rounded-2xl border border-zinc-200 shrink-0">
                        <QRCodeSVG value={answerCode} size={260} level="L" marginSize={2} />
                      </div>
                      <div className="flex-1 w-full space-y-2">
                        <div className="flex gap-2">
                          <input
                            readOnly
                            value={answerCode}
                            className="flex-1 px-3 py-2 rounded-xl bg-zinc-100 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-xs font-mono truncate"
                          />
                          <button
                            onClick={() => handleCopy(answerCode)}
                            className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-medium flex items-center gap-1.5"
                          >
                            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            {copied ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                          Waiting for sender to scan…
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Connected Workspace */}
        {connState === 'connected' && (
          <section className="space-y-6">
            <div className="flex items-center justify-between p-4 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60">
              <div className="flex items-center gap-3">
                <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                <div>
                  <div className="text-sm font-medium">
                    Connected to {remoteDevice || 'Peer'}
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    Encrypted WebRTC DataChannel • Ready to transfer
                  </div>
                </div>
              </div>
              <button
                onClick={handleDisconnect}
                className="text-xs px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                Disconnect
              </button>
            </div>

            {/* File Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (e.dataTransfer.files.length > 0) {
                  queueFilesToSend(e.dataTransfer.files);
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`cursor-pointer rounded-2xl border-2 border-dashed p-10 text-center transition-colors ${
                isDragging
                  ? 'border-zinc-900 dark:border-white bg-zinc-100 dark:bg-zinc-900'
                  : 'border-zinc-200 dark:border-zinc-800 hover:border-zinc-400 dark:hover:border-zinc-700 bg-white dark:bg-zinc-900/30'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) {
                    queueFilesToSend(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <Upload className="w-7 h-7 mx-auto text-zinc-400 mb-3" />
              <div className="text-sm font-medium">
                Select files or drag & drop here
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                Images, videos, PDFs, ZIPs, or any file type • Multiple files supported
              </p>
            </div>
          </section>
        )}

        {/* Incoming Transfer Approval */}
        {incomingRequest && (
          <section className="rounded-2xl border border-zinc-900 dark:border-zinc-100 bg-white dark:bg-zinc-900 p-5 shadow-lg space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold">Incoming File Transfer</h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {incomingRequest.length} file{incomingRequest.length > 1 ? 's' : ''} (
                  {formatBytes(incomingRequest.reduce((acc, f) => acc + f.size, 0))})
                </p>
              </div>
            </div>

            <div className="max-h-40 overflow-y-auto space-y-1.5">
              {incomingRequest.map((f) => (
                <div
                  key={f.id}
                  className="flex items-center justify-between text-xs py-1.5 px-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950"
                >
                  <span className="truncate font-medium pr-3">{f.name}</span>
                  <span className="text-zinc-500 shrink-0">{formatBytes(f.size)}</span>
                </div>
              ))}
            </div>

            <div className="flex gap-2 justify-end">
              <button
                onClick={() => handleRespondIncoming(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                Reject
              </button>
              <button
                onClick={() => handleRespondIncoming(true)}
                className="px-4 py-2 rounded-xl text-xs font-medium bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 hover:opacity-90"
              >
                Accept & Receive
              </button>
            </div>
          </section>
        )}

        {/* Transfers List */}
        {transfers.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Transfers
              </h3>
              {isTransferring && (
                <button
                  onClick={handleCancelActive}
                  className="text-xs text-red-600 dark:text-red-400 hover:underline flex items-center gap-1"
                >
                  <X className="w-3.5 h-3.5" /> Cancel Transfer
                </button>
              )}
            </div>

            <div className="space-y-2.5">
              {transfers.map((item) => {
                const pct =
                  item.meta.size > 0
                    ? Math.min(100, Math.round((item.bytesTransferred / item.meta.size) * 100))
                    : 100;

                return (
                  <div
                    key={item.id}
                    className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileIcon className="w-4 h-4 text-zinc-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-medium truncate">{item.meta.name}</div>
                          <div className="text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-2">
                            <span>{formatBytes(item.meta.size)}</span>
                            <span>•</span>
                            <span className="capitalize">
                              {item.direction === 'send' ? 'Sending' : 'Receiving'}
                            </span>
                            {item.status === 'transferring' && (
                              <>
                                <span>•</span>
                                <span>{formatSpeed(item.speedBps)}</span>
                                <span>•</span>
                                <span>ETA {formatEta(item.etaSeconds)}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.status === 'completed' && (
                          <>
                            {item.checksumMatch && (
                              <span
                                title="SHA-256 Verified"
                                className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400"
                              >
                                <ShieldCheck className="w-4 h-4" />
                              </span>
                            )}
                            {item.direction === 'receive' && item.downloadUrl && (
                              <a
                                href={item.downloadUrl}
                                download={item.meta.name}
                                className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 text-xs font-medium hover:opacity-90"
                              >
                                Download
                              </a>
                            )}
                            {item.direction === 'send' && (
                              <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                            )}
                          </>
                        )}
                        {(item.status === 'rejected' ||
                          item.status === 'cancelled' ||
                          item.status === 'error') && (
                          <span className="inline-flex items-center gap-1 text-xs text-red-500 capitalize">
                            <XCircle className="w-4 h-4" />
                            {item.status}
                          </span>
                        )}
                        {item.status === 'pending_approval' && (
                          <span className="text-xs text-amber-500">Waiting approval…</span>
                        )}
                        {item.status === 'verifying' && (
                          <span className="text-xs text-zinc-500">Verifying SHA-256…</span>
                        )}
                      </div>
                    </div>

                    {(item.status === 'transferring' || item.status === 'verifying') && (
                      <div className="w-full h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                        <div
                          className="h-full bg-zinc-900 dark:bg-white transition-all duration-150"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

export default App;
