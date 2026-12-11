import { WebSocketServer } from 'ws';

const PORT = process.env.PORT || 8080;
const wss = new WebSocketServer({ port: PORT });

// roomCode -> Set<WebSocket>
const rooms = new Map();

function generateCode() {
  let code;
  do {
    code = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(code));
  return code;
}

wss.on('connection', (ws) => {
  let currentRoom = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'CREATE_ROOM') {
      const code = generateCode();
      currentRoom = code;
      rooms.set(code, new Set([ws]));
      ws.send(JSON.stringify({ type: 'ROOM_CREATED', code }));
      return;
    }

    if (msg.type === 'JOIN_ROOM') {
      const code = String(msg.code || '').trim();
      const peers = rooms.get(code);
      if (!peers || peers.size === 0) {
        ws.send(JSON.stringify({ type: 'ERROR', message: 'Room not found or expired.' }));
        return;
      }
      if (peers.size >= 2) {
        ws.send(JSON.stringify({ type: 'ERROR', message: 'Room is already full.' }));
        return;
      }
      currentRoom = code;
      peers.add(ws);
      ws.send(JSON.stringify({ type: 'ROOM_JOINED', code }));
      for (const peer of peers) {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(JSON.stringify({ type: 'PEER_JOINED' }));
        }
      }
      return;
    }

    // Relay signaling messages (OFFER, ANSWER, ICE_CANDIDATE)
    if (currentRoom && rooms.has(currentRoom)) {
      for (const peer of rooms.get(currentRoom)) {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(JSON.stringify(msg));
        }
      }
    }
  });

  ws.on('close', () => {
    if (currentRoom && rooms.has(currentRoom)) {
      const peers = rooms.get(currentRoom);
      peers.delete(ws);
      for (const peer of peers) {
        if (peer.readyState === 1) {
          peer.send(JSON.stringify({ type: 'PEER_LEFT' }));
        }
      }
      if (peers.size === 0) {
        rooms.delete(currentRoom);
      }
    }
  });
});

console.log(`DROPZONE signaling server listening on ws://localhost:${PORT}`);
