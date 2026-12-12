const WebSocket = require('ws');
const PORT = process.env.PORT || 8080;
const wss = new WebSocket.Server({ port: PORT });

// rooms: roomCode -> { code, name, map, mode, hostId, roundLeft, clients: Map(id -> { ws, id, name, skin, state, lava }) }
const rooms = new Map();
let nextId = 1;

function listRooms() {
  return Array.from(rooms.values()).map(r => ({
    code: r.code,
    name: r.name,
    map: r.map,
    mode: r.mode,
    players: r.clients.size
  }));
}

function broadcastRoomList(targetWs = null) {
  const payload = JSON.stringify({ type: 'rooms', rooms: listRooms() });
  if (targetWs) {
    if (targetWs.readyState === WebSocket.OPEN) targetWs.send(payload);
    return;
  }
  wss.clients.forEach(c => {
    if (c.readyState === WebSocket.OPEN) c.send(payload);
  });
}

function broadcastToRoom(room, msg, excludeId = null) {
  const raw = JSON.stringify(msg);
  room.clients.forEach((p, pid) => {
    if (pid !== excludeId && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(raw);
    }
  });
}

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 5; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

setInterval(() => {
  rooms.forEach((room, code) => {
    if (room.clients.size === 0) {
      rooms.delete(code);
      return;
    }
    if (room.mode === 'tag') {
      room.roundLeft = Math.max(0, room.roundLeft - 0.5);
      broadcastToRoom(room, { type: 'timer', roundLeft: room.roundLeft });
      if (room.roundLeft <= 0) {
        room.roundLeft = 120;
      }
    }
  });
}, 500);

wss.on('connection', (ws) => {
  const clientId = 'p_' + (nextId++);
  let currentRoomCode = null;

  ws.send(JSON.stringify({ type: 'welcome', clientId }));
  broadcastRoomList(ws);

  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); } catch (e) { return; }

    if (data.type === 'list_rooms') {
      broadcastRoomList(ws);
      return;
    }

    if (data.type === 'create_room') {
      let code = (data.code || makeCode()).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || makeCode();
      while (rooms.has(code)) code = makeCode();

      const room = {
        code,
        name: (data.name || ('Сервер ' + code)).slice(0, 24),
        map: Number.isInteger(data.map) ? data.map : 0,
        mode: data.mode === 'tag' ? 'tag' : 'sand',
        hostId: clientId,
        roundLeft: 120,
        clients: new Map()
      };

      const player = {
        ws,
        id: clientId,
        name: (data.playerName || 'Игрок').slice(0, 16),
        skin: Number.isInteger(data.skin) ? data.skin : 1,
        lava: room.mode === 'tag',
        state: { x: 0, y: 0.1, z: 56, vx: 0, vy: 0, vz: 0, ry: 0, g: true, onWall: false, mantling: false, ph: 0 }
      };

      room.clients.set(clientId, player);
      rooms.set(code, room);
      currentRoomCode = code;

      const playersList = Array.from(room.clients.values()).map(p => ({
        id: p.id, name: p.name, skin: p.skin, lava: p.lava, state: p.state
      }));

      ws.send(JSON.stringify({
        type: 'joined',
        room: { code: room.code, name: room.name, map: room.map, mode: room.mode, roundLeft: room.roundLeft },
        youId: clientId,
        players: playersList
      }));

      broadcastToRoom(room, {
        type: 'player_join',
        player: { id: player.id, name: player.name, skin: player.skin, lava: player.lava, state: player.state }
      }, clientId);

      broadcastRoomList();
      return;
    }

    if (data.type === 'join_room') {
      const code = (data.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: 'error', message: 'Комната не найдена' }));
        return;
      }

      const hasLava = Array.from(room.clients.values()).some(p => p.lava);
      const player = {
        ws,
        id: clientId,
        name: (data.playerName || 'Игрок').slice(0, 16),
        skin: Number.isInteger(data.skin) ? data.skin : 1,
        lava: room.mode === 'tag' && !hasLava,
        state: { x: 0, y: 0.1, z: 56, vx: 0, vy: 0, vz: 0, ry: 0, g: true, onWall: false, mantling: false, ph: 0 }
      };

      room.clients.set(clientId, player);
      currentRoomCode = code;

      const playersList = Array.from(room.clients.values()).map(p => ({
        id: p.id, name: p.name, skin: p.skin, lava: p.lava, state: p.state
      }));

      ws.send(JSON.stringify({
        type: 'joined',
        room: { code: room.code, name: room.name, map: room.map, mode: room.mode, roundLeft: room.roundLeft },
        youId: clientId,
        players: playersList
      }));

      broadcastToRoom(room, {
        type: 'player_join',
        player: { id: player.id, name: player.name, skin: player.skin, lava: player.lava, state: player.state }
      }, clientId);

      broadcastRoomList();
      return;
    }

    if (!currentRoomCode || !rooms.has(currentRoomCode)) return;
    const room = rooms.get(currentRoomCode);
    const me = room.clients.get(clientId);
    if (!me) return;

    if (data.type === 'state' && data.state) {
      me.state = data.state;
      if (typeof data.skin === 'number') me.skin = data.skin;
      if (typeof data.name === 'string') me.name = data.name.slice(0, 16);
      broadcastToRoom(room, {
        type: 'state',
        id: clientId,
        name: me.name,
        skin: me.skin,
        lava: me.lava,
        state: me.state
      }, clientId);
    } else if (data.type === 'tag_pass' && data.targetId) {
      const target = room.clients.get(data.targetId);
      if (target && me.lava && !target.lava) {
        me.lava = false;
        target.lava = true;
        broadcastToRoom(room, {
          type: 'tag_update',
          fromId: clientId,
          toId: target.id
        });
      }
    } else if (data.type === 'leave_room') {
      room.clients.delete(clientId);
      broadcastToRoom(room, { type: 'player_leave', id: clientId });
      if (room.clients.size === 0) rooms.delete(currentRoomCode);
      currentRoomCode = null;
      broadcastRoomList();
    }
  });

  ws.on('close', () => {
    if (!currentRoomCode || !rooms.has(currentRoomCode)) return;
    const room = rooms.get(currentRoomCode);
    room.clients.delete(clientId);
    broadcastToRoom(room, { type: 'player_leave', id: clientId });
    if (room.clients.size === 0) rooms.delete(currentRoomCode);
    broadcastRoomList();
  });
});

console.log('Gorilla MP Server listening on port', PORT); 
