const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

const MAP_W = 2400;
const MAP_H = 1600;
const FACTIONS = {
  GER: { name: '독일 제국', color: '#4a69bd' },
  FRA: { name: '프랑스 공화국', color: '#e55039' },
  GBR: { name: '대영 제국', color: '#f6b93b' }
};

// 서버(채널) 초기화 함수
function createRoom(id, name, maxPlayers) {
  const resources = [];
  // 맵 전역에 보급품(자원 노드) 배치
  for (let i = 0; i < 18; i++) {
    resources.push({
      id: `res_${i}`,
      x: 200 + (i % 6) * 400 + (Math.random() * 80 - 40),
      y: 250 + Math.floor(i / 6) * 550 + (Math.random() * 80 - 40),
      amount: 5000
    });
  }
  return {
    id,
    name,
    maxPlayers,
    players: {},   // socketId -> { id, nickname, faction, color, supplies }
    units: {},     // unitId -> { id, ownerId, type, x, y, tx, ty, hp, maxHp, range, dmg, speed, cooldown, cargo, targetId }
    buildings: {}, // bldId -> { id, ownerId, type, x, y, hp, maxHp }
    resources,
    bullets: []    // 시각 효과용 투사체 이벤트
  };
}

// 3개의 온라인 전장 서버 생성
const rooms = {
  'west-front': createRoom('west-front', '🇪🇺 [서버 1] 서부 전선 (플랑드르 평원)', 8),
  'east-front': createRoom('east-front', '🇪🇺 [서버 2] 동부 전선 (프로이센 대평원)', 8),
  'alps-front': createRoom('alps-front', '🇪🇺 [서버 3] 남부 전선 (알프스 요새)', 6)
};

let uidCounter = 1;
const nextId = (prefix) => `${prefix}_${uidCounter++}`;

// 플레이어 기지 및 초기 유닛 스폰
function spawnPlayerBase(room, socketId, nickname, factionKey) {
  const faction = FACTIONS[factionKey] || FACTIONS.GER;
  // 기존 기지들과 최대한 떨어진 위치 찾기
  let spawnX = 300 + Math.random() * (MAP_W - 600);
  let spawnY = 300 + Math.random() * (MAP_H - 600);

  room.players[socketId] = {
    id: socketId,
    nickname: nickname || `사령관_${socketId.slice(0, 4)}`,
    faction: factionKey,
    factionName: faction.name,
    color: faction.color,
    supplies: 250
  };

  // 사령부(HQ) 생성
  const hqId = nextId('hq');
  room.buildings[hqId] = {
    id: hqId,
    ownerId: socketId,
    type: 'HQ',
    x: spawnX,
    y: spawnY,
    hp: 1200,
    maxHp: 1200
  };

  // 초기 일꾼(공병) 2기 + 소총수 3기 지급
  for (let i = 0; i < 2; i++) {
    const id = nextId('u');
    room.units[id] = {
      id, ownerId: socketId, type: 'WORKER',
      x: spawnX + (i - 0.5) * 40, y: spawnY + 70,
      tx: spawnX + (i - 0.5) * 40, ty: spawnY + 70,
      hp: 60, maxHp: 60, range: 35, dmg: 5, speed: 130,
      cooldown: 0, cargo: 0, state: 'IDLE', targetResId: null
    };
  }
  for (let i = 0; i < 3; i++) {
    const id = nextId('u');
    room.units[id] = {
      id, ownerId: socketId, type: 'RIFLE',
      x: spawnX + (i - 1) * 35, y: spawnY + 115,
      tx: spawnX + (i - 1) * 35, ty: spawnY + 115,
      hp: 100, maxHp: 100, range: 170, dmg: 14, speed: 110,
      cooldown: 0, targetId: null
    };
  }
}

// 플레이어 퇴장 시 소유물 정리
function cleanupPlayer(room, socketId) {
  delete room.players[socketId];
  for (const id in room.units) {
    if (room.units[id].ownerId === socketId) delete room.units[id];
  }
  for (const id in room.buildings) {
    if (room.buildings[id].ownerId === socketId) delete room.buildings[id];
  }
}

io.on('connection', (socket) => {
  let currentRoomId = null;

  // 1. 서버 목록 요청
  socket.on('getRooms', () => {
    const list = Object.values(rooms).map(r => ({
      id: r.id,
      name: r.name,
      count: Object.keys(r.players).length,
      max: r.maxPlayers
    }));
    socket.emit('roomList', list);
  });

  // 2. 특정 서버 입장
  socket.on('joinRoom', ({ roomId, nickname, faction }) => {
    const room = rooms[roomId];
    if (!room) return;
    if (Object.keys(room.players).length >= room.maxPlayers) {
      socket.emit('joinError', '서버 인원이 가득 찼습니다.');
      return;
    }

    currentRoomId = roomId;
    socket.join(roomId);
    spawnPlayerBase(room, socket.id, nickname, faction);

    socket.emit('joined', {
      roomId,
      playerId: socket.id,
      mapW: MAP_W,
      mapH: MAP_H
    });
  });

  // 3. 유닛 이동 명령
  socket.on('cmdMove', ({ unitIds, x, y }) => {
    const room = rooms[currentRoomId];
    if (!room) return;
    unitIds.forEach((uid, idx) => {
      const u = room.units[uid];
      if (u && u.ownerId === socket.id) {
        // 부대 산개 오프셋
        const angle = (idx / Math.max(1, unitIds.length)) * Math.PI * 2;
        const spread = unitIds.length > 1 ? 22 : 0;
        u.tx = Math.max(20, Math.min(MAP_W - 20, x + Math.cos(angle) * spread));
        u.ty = Math.max(20, Math.min(MAP_H - 20, y + Math.sin(angle) * spread));
        u.targetId = null;
        u.state = 'MOVE';
      }
    });
  });

  // 4. 자원 채취 명령 (일꾼 전용)
  socket.on('cmdGather', ({ unitIds, resId }) => {
    const room = rooms[currentRoomId];
    if (!room) return;
    const res = room.resources.find(r => r.id === resId);
    if (!res) return;

    unitIds.forEach(uid => {
      const u = room.units[uid];
      if (u && u.ownerId === socket.id && u.type === 'WORKER') {
        u.state = 'GATHER';
        u.targetResId = resId;
        u.tx = res.x;
        u.ty = res.y;
      }
    });
  });

  // 5. 공격 타겟 지정
  socket.on('cmdAttack', ({ unitIds, targetId }) => {
    const room = rooms[currentRoomId];
    if (!room) return;
    unitIds.forEach(uid => {
      const u = room.units[uid];
      if (u && u.ownerId === socket.id) {
        u.targetId = targetId;
        u.state = 'ATTACK';
      }
    });
  });

  // 6. 유닛 생산 요청
  socket.on('trainUnit', ({ type }) => {
    const room = rooms[currentRoomId];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player) return;

    const costs = { WORKER: 50, RIFLE: 80, TANK: 200 };
    const cost = costs[type];
    if (!cost || player.supplies < cost) return;

    // 내 사령부 찾기
    const hq = Object.values(room.buildings).find(b => b.ownerId === socket.id && b.type === 'HQ');
    if (!hq) return;

    player.supplies -= cost;
    const id = nextId('u');
    const offsetX = (Math.random() - 0.5) * 80;

    if (type === 'WORKER') {
      room.units[id] = {
        id, ownerId: socket.id, type: 'WORKER',
        x: hq.x + offsetX, y: hq.y + 70, tx: hq.x + offsetX, ty: hq.y + 70,
        hp: 60, maxHp: 60, range: 35, dmg: 5, speed: 130, cooldown: 0, cargo: 0, state: 'IDLE'
      };
    } else if (type === 'RIFLE') {
      room.units[id] = {
        id, ownerId: socket.id, type: 'RIFLE',
        x: hq.x + offsetX, y: hq.y + 85, tx: hq.x + offsetX, ty: hq.y + 85,
        hp: 100, maxHp: 100, range: 170, dmg: 14, speed: 110, cooldown: 0
      };
    } else if (type === 'TANK') {
      room.units[id] = {
        id, ownerId: socket.id, type: 'TANK',
        x: hq.x + offsetX, y: hq.y + 95, tx: hq.x + offsetX, ty: hq.y + 95,
        hp: 320, maxHp: 320, range: 220, dmg: 38, speed: 80, cooldown: 0
      };
    }
  });

  socket.on('disconnect', () => {
    if (currentRoomId && rooms[currentRoomId]) {
      cleanupPlayer(rooms[currentRoomId], socket.id);
    }
  });
});

// ==========================================
// 서버 권위적 실시간 게임 루프 (초당 20틱 / 50ms)
// ==========================================
const TICK_RATE = 20;
const DT = 1 / TICK_RATE;

setInterval(() => {
  for (const roomId in rooms) {
    const room = rooms[roomId];
    if (Object.keys(room.players).length === 0) continue;

    room.bullets = [];

    for (const uid in room.units) {
      const u = room.units[uid];
      if (u.cooldown > 0) u.cooldown -= DT;

      // 1) 일꾼 자원 채취 루프
      if (u.type === 'WORKER' && (u.state === 'GATHER' || u.state === 'RETURN')) {
        const hq = Object.values(room.buildings).find(b => b.ownerId === u.ownerId && b.type === 'HQ');
        const res = room.resources.find(r => r.id === u.targetResId);

        if (u.state === 'GATHER' && res && res.amount > 0) {
          const dist = Math.hypot(res.x - u.x, res.y - u.y);
          if (dist > 30) {
            u.tx = res.x; u.ty = res.y;
          } else {
            // 채취 완료 -> 사령부 복귀
            const mined = Math.min(15, res.amount);
            res.amount -= mined;
            u.cargo = mined;
            u.state = 'RETURN';
          }
        } else if (u.state === 'RETURN' && hq) {
          const dist = Math.hypot(hq.x - u.x, hq.y - u.y);
          if (dist > 55) {
            u.tx = hq.x; u.ty = hq.y;
          } else {
            // 자원 반납
            if (room.players[u.ownerId]) {
              room.players[u.ownerId].supplies += u.cargo;
            }
            u.cargo = 0;
            u.state = 'GATHER';
          }
        }
      }

      // 2) 전투 타겟 추적 및 자동 교전
      let target = room.units[u.targetId] || room.buildings[u.targetId];
      if (target && target.ownerId === u.ownerId) target = null;

      // 수동 타겟이 없으면 사거리 내 적 자동 탐색
      if (!target && u.type !== 'WORKER') {
        let minDist = u.range + 40;
        for (const eid in room.units) {
          const enemy = room.units[eid];
          if (enemy.ownerId !== u.ownerId) {
            const d = Math.hypot(enemy.x - u.x, enemy.y - u.y);
            if (d < minDist) { minDist = d; target = enemy; }
          }
        }
        if (!target) {
          for (const bid in room.buildings) {
            const eb = room.buildings[bid];
            if (eb.ownerId !== u.ownerId) {
              const d = Math.hypot(eb.x - u.x, eb.y - u.y);
              if (d < minDist) { minDist = d; target = eb; }
            }
          }
        }
      }

      if (target) {
        const dist = Math.hypot(target.x - u.x, target.y - u.y);
        if (dist > u.range) {
          u.tx = target.x;
          u.ty = target.y;
        } else {
          // 사거리 내 도달 -> 정지 후 사격
          u.tx = u.x;
          u.ty = u.y;
          if (u.cooldown <= 0) {
            u.cooldown = u.type === 'TANK' ? 1.4 : 0.8;
            target.hp -= u.dmg;
            room.bullets.push({ x1: u.x, y1: u.y, x2: target.x, y2: target.y, type: u.type });

            if (target.hp <= 0) {
              if (room.units[target.id]) delete room.units[target.id];
              if (room.buildings[target.id]) {
                const deadOwner = target.ownerId;
                delete room.buildings[target.id];
                // 사령부 파괴 시 패배 처리 후 자동 재스폰
                if (room.players[deadOwner]) {
                  io.to(deadOwner).emit('notice', '사령부가 파괴되었습니다! 새 전선에 재투입됩니다.');
                  cleanupPlayer(room, deadOwner);
                  spawnPlayerBase(room, deadOwner, '재건된 사령부', 'GER');
                }
              }
              u.targetId = null;
            }
          }
        }
      }

      // 3) 이동 처리
      const dx = u.tx - u.x;
      const dy = u.ty - u.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 3) {
        u.x += (dx / dist) * u.speed * DT;
        u.y += (dy / dist) * u.speed * DT;
      }
    }

    // 방 안의 모든 플레이어에게 현재 전장 상태 브로드캐스트
    io.to(roomId).emit('state', {
      players: room.players,
      units: room.units,
      buildings: room.buildings,
      resources: room.resources,
      bullets: room.bullets
    });
  }
}, 1000 / TICK_RATE);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Europe RTS Server running on port ${PORT}`);
});