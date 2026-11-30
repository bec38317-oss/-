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

const MAP_W = 4200;
const MAP_H = 2500;

const FACTIONS = {
  GER: { name: '독일 제국', color: '#3b82f6' },
  FRA: { name: '프랑스 공화국', color: '#ef4444' },
  GBR: { name: '대영 제국', color: '#f59e0b' },
  RUS: { name: '러시아 제국', color: '#10b981' },
  USA: { name: '미합중국', color: '#06b6d4' }
};

// 인간 5종 + 기계 3종
const UNIT_SPECS = {
  WORKER:    { kind: 'HUMAN', costSup: 50,  costSteel: 0,   hp: 75,  armor: 0,  range: 44,  dmg: 8,  speed: 140, fireCd: 0.85, reloadTime: 0.45, projSpeed: 0,    splash: 0,  air: false, clip: 6 },
  RIFLE:     { kind: 'HUMAN', costSup: 80,  costSteel: 10,  hp: 120, armor: 1,  range: 205, dmg: 17, speed: 122, fireCd: 0.55, reloadTime: 0.85, projSpeed: 820,  splash: 0,  air: false, clip: 14 },
  GRENADIER: { kind: 'HUMAN', costSup: 120, costSteel: 25,  hp: 145, armor: 2,  range: 185, dmg: 32, speed: 112, fireCd: 1.15, reloadTime: 1.05, projSpeed: 470,  splash: 62, air: false, clip: 4 },
  SNIPER:    { kind: 'HUMAN', costSup: 150, costSteel: 30,  hp: 95,  armor: 1,  range: 375, dmg: 54, speed: 108, fireCd: 1.45, reloadTime: 1.25, projSpeed: 1200, splash: 0,  air: false, clip: 5 },
  COMMANDO:  { kind: 'HUMAN', costSup: 170, costSteel: 40,  hp: 170, armor: 3,  range: 170, dmg: 26, speed: 152, fireCd: 0.36, reloadTime: 0.75, projSpeed: 880,  splash: 0,  air: false, clip: 24 },
  TANK:      { kind: 'MECH',  costSup: 220, costSteel: 95,  hp: 420, armor: 9,  range: 250, dmg: 48, speed: 90,  fireCd: 1.25, reloadTime: 1.05, projSpeed: 660,  splash: 48, air: false, clip: 8 },
  ARTILLERY: { kind: 'MECH',  costSup: 260, costSteel: 125, hp: 190, armor: 5,  range: 490, dmg: 72, speed: 72,  fireCd: 1.85, reloadTime: 1.45, projSpeed: 500,  splash: 90, air: false, clip: 3 },
  BOMBER:    { kind: 'MECH',  costSup: 300, costSteel: 150, hp: 270, armor: 6,  range: 295, dmg: 80, speed: 185, fireCd: 1.5,  reloadTime: 1.15, projSpeed: 540,  splash: 105,air: true,  clip: 4 }
};

const BLD_SPECS = {
  HQ:       { costSup: 0,   costSteel: 0,   hp: 1900, buildTime: 0,   size: 48 },
  BARRACKS: { costSup: 140, costSteel: 30,  hp: 780,  buildTime: 5.5, size: 36 },
  FACTORY:  { costSup: 220, costSteel: 80,  hp: 980,  buildTime: 7.5, size: 40 },
  AIRFIELD: { costSup: 250, costSteel: 100, hp: 880,  buildTime: 7.5, size: 40 },
  RESEARCH: { costSup: 180, costSteel: 70,  hp: 740,  buildTime: 6.5, size: 36 }
};

const TECH_MAX_LV = 5;
const TECH_BASE_COST = {
  GUN:   { sup: 100, steel: 40 },
  TANK:  { sup: 120, steel: 60 },
  RANGE: { sup: 110, steel: 50 },
  DMG:   { sup: 120, steel: 55 },
  ARMOR: { sup: 110, steel: 55 }
};

function createRoom(id, name, maxPlayers) {
  const resources = [];
  for (let i = 0; i < 40; i++) {
    const col = i % 10;
    const row = Math.floor(i / 10);
    resources.push({
      id: `res_${i}`,
      kind: i % 3 === 2 ? 'STEEL' : 'SUPPLY',
      x: 340 + col * 390 + (Math.random() * 110 - 55),
      y: 300 + row * 520 + (Math.random() * 110 - 55),
      amount: 9000
    });
  }
  return {
    id,
    name,
    maxPlayers,
    players: {},
    units: {},
    buildings: {},
    resources,
    projectiles: [],
    particles: [],
    shockwaves: []
  };
}

const rooms = {
  'world-1': createRoom('world-1', '🌍 [세계 전장 1] 유라시아·대서양 총력전', 12),
  'world-2': createRoom('world-2', '🌐 [세계 전장 2] 다극 패권 대전', 12),
  'world-3': createRoom('world-3', '🗺️ [세계 전장 3] 대륙간 보급로 쟁탈전', 10)
};

let uidCounter = 1;
const nextId = (prefix) => `${prefix}_${uidCounter++}`;

function getUnitStats(u, player) {
  const base = UNIT_SPECS[u.type];
  const techs = (player && player.techs) || { GUN: 0, TANK: 0, RANGE: 0, DMG: 0, ARMOR: 0 };

  let dmg = base.dmg * (1 + techs.DMG * 0.15);
  let range = base.range + techs.RANGE * 24;
  let armor = base.armor + techs.ARMOR * 2;
  let speed = base.speed;

  if (base.kind === 'HUMAN' && techs.GUN > 0) {
    dmg *= 1 + techs.GUN * 0.13;
    speed *= 1 + techs.GUN * 0.04;
  }
  if (base.kind === 'MECH' && techs.TANK > 0) {
    dmg *= 1 + techs.TANK * 0.14;
    armor += techs.TANK * 2;
  }

  return {
    ...base,
    dmg: Math.round(dmg),
    range: Math.round(range),
    armor: Math.round(armor),
    speed: Math.round(speed)
  };
}

function spawnParticles(room, x, y, count, color, speedMax, life, size) {
  for (let i = 0; i < count; i++) {
    const ang = Math.random() * Math.PI * 2;
    const spd = (0.2 + Math.random() * 0.8) * speedMax;
    room.particles.push({
      x,
      y,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      color,
      life: life * (0.6 + Math.random() * 0.6),
      maxLife: life,
      size: size * (0.65 + Math.random() * 0.75)
    });
  }
}

function spawnShockwave(room, x, y, maxRadius, color) {
  room.shockwaves.push({
    x,
    y,
    radius: 6,
    maxRadius,
    color,
    life: 0.35,
    maxLife: 0.35
  });
}

function spawnPlayerBase(room, socketId, nickname, factionKey) {
  const faction = FACTIONS[factionKey] || FACTIONS.GER;
  const existingHq = Object.values(room.buildings).filter(b => b.type === 'HQ');

  let bestX = 650 + Math.random() * (MAP_W - 1300);
  let bestY = 480 + Math.random() * (MAP_H - 960);
  let bestScore = -1;

  for (let attempt = 0; attempt < 30; attempt++) {
    const cx = 480 + Math.random() * (MAP_W - 960);
    const cy = 400 + Math.random() * (MAP_H - 800);
    let minD = Infinity;
    for (const hq of existingHq) {
      minD = Math.min(minD, Math.hypot(hq.x - cx, hq.y - cy));
    }
    if (existingHq.length === 0 || minD > bestScore) {
      bestScore = minD;
      bestX = cx;
      bestY = cy;
    }
  }

  room.players[socketId] = {
    id: socketId,
    nickname: nickname || `사령관_${socketId.slice(0, 4)}`,
    faction: factionKey,
    factionName: faction.name,
    color: faction.color,
    supplies: 500,
    steel: 180,
    techs: { GUN: 0, TANK: 0, RANGE: 0, DMG: 0, ARMOR: 0 }
  };

  const hqId = nextId('hq');
  room.buildings[hqId] = {
    id: hqId,
    ownerId: socketId,
    type: 'HQ',
    x: bestX,
    y: bestY,
    hp: BLD_SPECS.HQ.hp,
    maxHp: BLD_SPECS.HQ.hp,
    built: true,
    buildProgress: 1
  };

  const barId = nextId('bld');
  room.buildings[barId] = {
    id: barId,
    ownerId: socketId,
    type: 'BARRACKS',
    x: bestX + 130,
    y: bestY - 40,
    hp: BLD_SPECS.BARRACKS.hp,
    maxHp: BLD_SPECS.BARRACKS.hp,
    built: true,
    buildProgress: 1
  };

  const resId = nextId('bld');
  room.buildings[resId] = {
    id: resId,
    ownerId: socketId,
    type: 'RESEARCH',
    x: bestX - 130,
    y: bestY - 40,
    hp: BLD_SPECS.RESEARCH.hp,
    maxHp: BLD_SPECS.RESEARCH.hp,
    built: true,
    buildProgress: 1
  };

  for (let i = 0; i < 3; i++) {
    const id = nextId('u');
    const spec = UNIT_SPECS.WORKER;
    room.units[id] = {
      id, ownerId: socketId, type: 'WORKER',
      x: bestX + (i - 1) * 38, y: bestY + 82,
      tx: bestX + (i - 1) * 38, ty: bestY + 82,
      angle: Math.PI / 2, walkPhase: Math.random() * 6,
      recoil: 0, reloadTimer: 0, maxReload: 1, muzzleFlash: 0,
      hp: spec.hp, maxHp: spec.hp,
      cooldown: 0, ammo: spec.clip, maxAmmo: spec.clip,
      cargo: 0, cargoKind: 'SUPPLY',
      state: 'IDLE', targetResId: null, targetId: null, targetBldId: null
    };
  }

  for (let i = 0; i < 4; i++) {
    const id = nextId('u');
    const spec = UNIT_SPECS.RIFLE;
    room.units[id] = {
      id, ownerId: socketId, type: 'RIFLE',
      x: bestX + (i - 1.5) * 36, y: bestY + 124,
      tx: bestX + (i - 1.5) * 36, ty: bestY + 124,
      angle: 0, walkPhase: Math.random() * 6,
      recoil: 0, reloadTimer: 0, maxReload: 1, muzzleFlash: 0,
      hp: spec.hp, maxHp: spec.hp,
      cooldown: 0, ammo: spec.clip, maxAmmo: spec.clip,
      cargo: 0, cargoKind: 'SUPPLY',
      state: 'IDLE', targetResId: null, targetId: null, targetBldId: null
    };
  }
}

function cleanupPlayer(room, socketId) {
  delete room.players[socketId];
  for (const id in room.units) {
    if (room.units[id].ownerId === socketId) delete room.units[id];
  }
  for (const id in room.buildings) {
    if (room.buildings[id].ownerId === socketId) delete room.buildings[id];
  }
}

function applyDamage(room, targetId, rawDmg, attackerOwnerId) {
  const unit = room.units[targetId];
  if (unit && unit.ownerId !== attackerOwnerId) {
    const targetOwner = room.players[unit.ownerId];
    const tStats = getUnitStats(unit, targetOwner);
    const finalDmg = Math.max(3, Math.round(rawDmg - tStats.armor * 0.5));
    unit.hp -= finalDmg;
    spawnParticles(room, unit.x, unit.y, 5, '#ef4444', 100, 0.32, 3.2);
    if (unit.hp <= 0) {
      spawnParticles(room, unit.x, unit.y, 18, '#f97316', 180, 0.6, 4.8);
      spawnShockwave(room, unit.x, unit.y, 28, '#fb923c');
      delete room.units[targetId];
    }
    return;
  }
  const bld = room.buildings[targetId];
  if (bld && bld.ownerId !== attackerOwnerId) {
    bld.hp -= Math.max(4, Math.round(rawDmg));
    spawnParticles(room, bld.x + (Math.random() - 0.5) * 32, bld.y + (Math.random() - 0.5) * 32, 6, '#fbbf24', 110, 0.38, 3.6);
    if (bld.hp <= 0) {
      spawnParticles(room, bld.x, bld.y, 32, '#ef4444', 240, 0.85, 6.5);
      spawnShockwave(room, bld.x, bld.y, 75, '#f87171');
      const deadOwner = bld.ownerId;
      delete room.buildings[targetId];
      if (bld.type === 'HQ' && room.players[deadOwner]) {
        const prevFaction = room.players[deadOwner].faction;
        const prevNick = room.players[deadOwner].nickname;
        io.to(deadOwner).emit('notice', '사령부가 함락되었습니다! 새 전선 기지로 재편성됩니다.');
        cleanupPlayer(room, deadOwner);
        spawnPlayerBase(room, deadOwner, prevNick, prevFaction);
      }
    }
  }
}

function applySplashDamage(room, x, y, radius, rawDmg, attackerOwnerId) {
  spawnParticles(room, x, y, 22, '#fb923c', 210, 0.6, 5.2);
  spawnParticles(room, x, y, 12, '#fef08a', 130, 0.38, 3.2);
  spawnShockwave(room, x, y, radius, '#fb923c');

  for (const uid in room.units) {
    const u = room.units[uid];
    if (u && u.ownerId !== attackerOwnerId) {
      const d = Math.hypot(u.x - x, u.y - y);
      if (d <= radius) {
        const falloff = 1 - (d / (radius + 1)) * 0.45;
        applyDamage(room, uid, rawDmg * falloff, attackerOwnerId);
      }
    }
  }
  for (const bid in room.buildings) {
    const b = room.buildings[bid];
    if (b && b.ownerId !== attackerOwnerId) {
      const d = Math.hypot(b.x - x, b.y - y);
      if (d <= radius + BLD_SPECS[b.type].size * 0.5) {
        applyDamage(room, bid, rawDmg * 0.85, attackerOwnerId);
      }
    }
  }
}

io.on('connection', (socket) => {
  let currentRoomId = null;

  socket.on('getRooms', () => {
    const list = Object.values(rooms).map(r => ({
      id: r.id,
      name: r.name,
      count: Object.keys(r.players).length,
      max: r.maxPlayers
    }));
    socket.emit('roomList', list);
  });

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

  socket.on('cmdMove', ({ unitIds, x, y }) => {
    const room = rooms[currentRoomId];
    if (!room || !Array.isArray(unitIds)) return;
    unitIds.forEach((uid, idx) => {
      const u = room.units[uid];
      if (u && u.ownerId === socket.id) {
        const angle = (idx / Math.max(1, unitIds.length)) * Math.PI * 2;
        const spread = unitIds.length > 1 ? Math.min(115, 22 + unitIds.length * 4) : 0;
        u.tx = Math.max(60, Math.min(MAP_W - 60, x + Math.cos(angle) * spread));
        u.ty = Math.max(60, Math.min(MAP_H - 60, y + Math.sin(angle) * spread));
        u.targetId = null;
        u.targetResId = null;
        u.targetBldId = null;
        u.state = 'MOVE';
      }
    });
  });

  socket.on('cmdGather', ({ unitIds, resId }) => {
    const room = rooms[currentRoomId];
    if (!room || !Array.isArray(unitIds)) return;
    const res = room.resources.find(r => r.id === resId);
    if (!res) return;

    unitIds.forEach(uid => {
      const u = room.units[uid];
      if (u && u.ownerId === socket.id && u.type === 'WORKER') {
        u.state = 'GATHER';
        u.targetResId = resId;
        u.targetId = null;
        u.targetBldId = null;
        u.tx = res.x;
        u.ty = res.y;
      }
    });
  });

  socket.on('cmdAttack', ({ unitIds, targetId }) => {
    const room = rooms[currentRoomId];
    if (!room || !Array.isArray(unitIds)) return;
    unitIds.forEach(uid => {
      const u = room.units[uid];
      if (u && u.ownerId === socket.id) {
        u.targetId = targetId;
        u.targetResId = null;
        u.targetBldId = null;
        u.state = 'ATTACK';
      }
    });
  });

  socket.on('startConstruct', ({ type, x, y, builderIds }) => {
    const room = rooms[currentRoomId];
    if (!room) return;
    const player = room.players[socket.id];
    const spec = BLD_SPECS[type];
    if (!player || !spec || type === 'HQ') return;
    if (player.supplies < spec.costSup || player.steel < spec.costSteel) {
      socket.emit('notice', '자원(보급품/강철)이 부족합니다.');
      return;
    }

    const bx = Math.max(120, Math.min(MAP_W - 120, x));
    const by = Math.max(120, Math.min(MAP_H - 120, y));

    player.supplies -= spec.costSup;
    player.steel -= spec.costSteel;

    const bldId = nextId('bld');
    room.buildings[bldId] = {
      id: bldId,
      ownerId: socket.id,
      type,
      x: bx,
      y: by,
      hp: Math.max(80, Math.round(spec.hp * 0.2)),
      maxHp: spec.hp,
      built: false,
      buildProgress: 0.1
    };

    let workers = Array.isArray(builderIds)
      ? builderIds.map(id => room.units[id]).filter(u => u && u.ownerId === socket.id && u.type === 'WORKER')
      : [];

    if (workers.length === 0) {
      const myWorkers = Object.values(room.units).filter(u => u.ownerId === socket.id && u.type === 'WORKER');
      myWorkers.sort((a, b) => Math.hypot(a.x - bx, a.y - by) - Math.hypot(b.x - bx, b.y - by));
      if (myWorkers[0]) workers = [myWorkers[0]];
    }

    workers.forEach(w => {
      w.state = 'BUILD';
      w.targetBldId = bldId;
      w.targetResId = null;
      w.targetId = null;
      w.tx = bx;
      w.ty = by + 36;
    });
  });

  socket.on('researchTech', ({ techKey }) => {
    const room = rooms[currentRoomId];
    if (!room) return;
    const player = room.players[socket.id];
    const baseCost = TECH_BASE_COST[techKey];
    if (!player || !baseCost) return;

    const curLv = player.techs[techKey] || 0;
    if (curLv >= TECH_MAX_LV) {
      socket.emit('notice', '이미 최대 단계(Lv.5)에 도달했습니다.');
      return;
    }

    const costSup = Math.round(baseCost.sup * (1 + curLv * 0.65));
    const costSteel = Math.round(baseCost.steel * (1 + curLv * 0.65));
    if (player.supplies < costSup || player.steel < costSteel) {
      socket.emit('notice', `연구 자원 부족 (필요: 보급 ${costSup}, 강철 ${costSteel})`);
      return;
    }

    player.supplies -= costSup;
    player.steel -= costSteel;
    player.techs[techKey] = curLv + 1;
    socket.emit('notice', `[연구 완료] ${techKey} Lv.${curLv + 1} 달성!`);
  });

  socket.on('trainUnit', ({ type }) => {
    const room = rooms[currentRoomId];
    if (!room) return;
    const player = room.players[socket.id];
    const spec = UNIT_SPECS[type];
    if (!player || !spec) return;

    if (player.supplies < spec.costSup || player.steel < spec.costSteel) {
      socket.emit('notice', `자원 부족 (필요: 보급 ${spec.costSup}, 강철 ${spec.costSteel})`);
      return;
    }

    const myBuiltBlds = Object.values(room.buildings).filter(b => b.ownerId === socket.id && b.built);
    if (myBuiltBlds.length === 0) return;

    let spawnBld = myBuiltBlds.find(b => b.type === 'HQ');
    if (['RIFLE', 'GRENADIER', 'SNIPER', 'COMMANDO'].includes(type)) {
      spawnBld = myBuiltBlds.find(b => b.type === 'BARRACKS') || spawnBld;
    } else if (['TANK', 'ARTILLERY'].includes(type)) {
      spawnBld = myBuiltBlds.find(b => b.type === 'FACTORY') || spawnBld;
    } else if (type === 'BOMBER') {
      spawnBld = myBuiltBlds.find(b => b.type === 'AIRFIELD') || spawnBld;
    }

    player.supplies -= spec.costSup;
    player.steel -= spec.costSteel;

    const id = nextId('u');
    const ox = (Math.random() - 0.5) * 80;
    const oy = 58 + Math.random() * 24;

    room.units[id] = {
      id,
      ownerId: socket.id,
      type,
      x: spawnBld.x + ox,
      y: spawnBld.y + oy,
      tx: spawnBld.x + ox,
      ty: spawnBld.y + oy + 16,
      angle: Math.PI / 2,
      walkPhase: 0,
      recoil: 0,
      reloadTimer: 0,
      maxReload: 1,
      muzzleFlash: 0,
      hp: spec.hp,
      maxHp: spec.hp,
      cooldown: 0,
      ammo: spec.clip,
      maxAmmo: spec.clip,
      cargo: 0,
      cargoKind: 'SUPPLY',
      state: 'IDLE',
      targetResId: null,
      targetId: null,
      targetBldId: null
    };
  });

  socket.on('disconnect', () => {
    if (currentRoomId && rooms[currentRoomId]) {
      cleanupPlayer(rooms[currentRoomId], socket.id);
    }
  });
});

// ==========================================
// 서버 권위적 실시간 게임 루프 (초당 20틱)
// ==========================================
const TICK_RATE = 20;
const DT = 1 / TICK_RATE;

setInterval(() => {
  for (const roomId in rooms) {
    const room = rooms[roomId];
    if (Object.keys(room.players).length === 0) continue;

    for (let i = room.shockwaves.length - 1; i >= 0; i--) {
      const sw = room.shockwaves[i];
      sw.life -= DT;
      if (sw.life <= 0) {
        room.shockwaves.splice(i, 1);
        continue;
      }
      const prog = 1 - sw.life / sw.maxLife;
      sw.radius = 8 + (sw.maxRadius - 8) * prog;
    }

    for (let i = room.particles.length - 1; i >= 0; i--) {
      const pt = room.particles[i];
      pt.life -= DT;
      if (pt.life <= 0) {
        room.particles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * DT;
      pt.y += pt.vy * DT;
      pt.vx *= 0.92;
      pt.vy *= 0.92;
    }

    for (let i = room.projectiles.length - 1; i >= 0; i--) {
      const p = room.projectiles[i];
      p.life -= DT;
      if (p.life <= 0) {
        room.projectiles.splice(i, 1);
        continue;
      }

      if (p.targetId && !p.splash) {
        const liveT = room.units[p.targetId] || room.buildings[p.targetId];
        if (liveT) {
          p.tx = liveT.x;
          p.ty = liveT.y;
        }
      }

      const dx = p.tx - p.x;
      const dy = p.ty - p.y;
      const dist = Math.hypot(dx, dy);
      const step = p.speed * DT;

      if (p.type === 'ARTILLERY' || p.type === 'GRENADIER' || p.type === 'BOMBER') {
        spawnParticles(room, p.x, p.y, 1, 'rgba(226,232,240,0.7)', 28, 0.25, 2.6);
      }

      if (dist <= step + 8) {
        if (p.splash > 0) {
          applySplashDamage(room, p.tx, p.ty, p.splash, p.dmg, p.ownerId);
        } else {
          if (p.targetId) applyDamage(room, p.targetId, p.dmg, p.ownerId);
          spawnParticles(room, p.tx, p.ty, 6, '#fef08a', 100, 0.22, 2.8);
        }
        room.projectiles.splice(i, 1);
      } else {
        p.x += (dx / dist) * step;
        p.y += (dy / dist) * step;
      }
    }

    for (const uid in room.units) {
      const u = room.units[uid];
      if (!u) continue;
      const owner = room.players[u.ownerId];
      const stats = getUnitStats(u, owner);

      if (u.cooldown > 0) u.cooldown -= DT;
      if (u.recoil > 0) u.recoil = Math.max(0, u.recoil - DT * 4.2);
      if (u.muzzleFlash > 0) u.muzzleFlash = Math.max(0, u.muzzleFlash - DT * 9);

      if (u.reloadTimer > 0) {
        u.reloadTimer -= DT;
        if (u.reloadTimer <= 0) {
          u.ammo = u.maxAmmo;
        }
      }

      if (u.type === 'WORKER' && u.state === 'BUILD') {
        const bld = room.buildings[u.targetBldId];
        if (!bld || bld.built) {
          u.state = 'IDLE';
          u.targetBldId = null;
        } else {
          const dist = Math.hypot(bld.x - u.x, bld.y - u.y);
          if (dist > 58) {
            u.tx = bld.x;
            u.ty = bld.y + 36;
          } else {
            u.tx = u.x;
            u.ty = u.y;
            u.angle = Math.atan2(bld.y - u.y, bld.x - u.x);
            u.walkPhase += DT * 14;
            const bSpec = BLD_SPECS[bld.type];
            const rate = DT / Math.max(2, bSpec.buildTime || 6);
            bld.buildProgress = Math.min(1, (bld.buildProgress || 0) + rate);
            bld.hp = Math.min(bld.maxHp, Math.round(bld.maxHp * bld.buildProgress));
            if (Math.random() < 0.4) {
              spawnParticles(room, bld.x + (Math.random() - 0.5) * 30, bld.y + (Math.random() - 0.5) * 30, 1, '#facc15', 70, 0.25, 2.6);
            }
            if (bld.buildProgress >= 1) {
              bld.built = true;
              bld.hp = bld.maxHp;
              u.state = 'IDLE';
              u.targetBldId = null;
            }
          }
        }
      }

      if (u.type === 'WORKER' && (u.state === 'GATHER' || u.state === 'RETURN')) {
        const hq = Object.values(room.buildings).find(b => b.ownerId === u.ownerId && b.type === 'HQ' && b.built);
        const res = room.resources.find(r => r.id === u.targetResId);

        if (u.state === 'GATHER' && res && res.amount > 0) {
          const dist = Math.hypot(res.x - u.x, res.y - u.y);
          if (dist > 36) {
            u.tx = res.x;
            u.ty = res.y;
          } else {
            u.tx = u.x;
            u.ty = u.y;
            u.angle = Math.atan2(res.y - u.y, res.x - u.x);
            u.walkPhase += DT * 11;
            const mined = Math.min(25, res.amount);
            res.amount -= mined;
            u.cargo = mined;
            u.cargoKind = res.kind;
            u.state = 'RETURN';
          }
        } else if (u.state === 'RETURN' && hq) {
          const dist = Math.hypot(hq.x - u.x, hq.y - u.y);
          if (dist > 68) {
            u.tx = hq.x;
            u.ty = hq.y;
          } else {
            if (owner) {
              if (u.cargoKind === 'STEEL') owner.steel += u.cargo;
              else owner.supplies += u.cargo;
            }
            u.cargo = 0;
            u.state = 'GATHER';
          }
        }
      }

      let target = room.units[u.targetId] || room.buildings[u.targetId];
      if (target && target.ownerId === u.ownerId) target = null;

      if (!target && u.type !== 'WORKER') {
        let minDist = stats.range + 75;
        for (const eid in room.units) {
          const enemy = room.units[eid];
          if (enemy.ownerId !== u.ownerId) {
            const d = Math.hypot(enemy.x - u.x, enemy.y - u.y);
            if (d < minDist) {
              minDist = d;
              target = enemy;
            }
          }
        }
        if (!target) {
          for (const bid in room.buildings) {
            const eb = room.buildings[bid];
            if (eb.ownerId !== u.ownerId) {
              const d = Math.hypot(eb.x - u.x, eb.y - u.y);
              if (d < minDist) {
                minDist = d;
                target = eb;
              }
            }
          }
        }
      }

      if (target) {
        const dist = Math.hypot(target.x - u.x, target.y - u.y);
        u.angle = Math.atan2(target.y - u.y, target.x - u.x);

        if (dist > stats.range) {
          u.tx = target.x;
          u.ty = target.y;
        } else {
          u.tx = u.x;
          u.ty = u.y;

          if (u.reloadTimer <= 0 && u.cooldown <= 0) {
            u.cooldown = stats.fireCd;
            u.recoil = 1;
            u.muzzleFlash = 1;
            u.ammo -= 1;
            if (u.ammo <= 0) {
              u.reloadTimer = stats.reloadTime;
              u.maxReload = stats.reloadTime;
            }

            const muzzleX = u.x + Math.cos(u.angle) * 16;
            const muzzleY = u.y + Math.sin(u.angle) * 16;
            spawnParticles(room, muzzleX, muzzleY, 4, '#fde047', 90, 0.14, 3);

            if (stats.projSpeed > 0) {
              const colorMap = {
                RIFLE: '#fef08a',
                GRENADIER: '#fb923c',
                SNIPER: '#38bdf8',
                COMMANDO: '#f87171',
                TANK: '#f97316',
                ARTILLERY: '#f43f5e',
                BOMBER: '#ef4444'
              };
              room.projectiles.push({
                id: nextId('p'),
                ownerId: u.ownerId,
                targetId: target.id,
                type: u.type,
                x: muzzleX,
                y: muzzleY,
                tx: target.x,
                ty: target.y,
                speed: stats.projSpeed,
                dmg: stats.dmg,
                splash: stats.splash,
                color: colorMap[u.type] || '#fde047',
                life: 2.5
              });
            } else {
              applyDamage(room, target.id, stats.dmg, u.ownerId);
            }
          }
        }
      }

      const dx = u.tx - u.x;
      const dy = u.ty - u.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 3) {
        if (!target) u.angle = Math.atan2(dy, dx);
        u.walkPhase += DT * (stats.speed * 0.13);
        u.x += (dx / dist) * stats.speed * DT;
        u.y += (dy / dist) * stats.speed * DT;
      }
    }

    io.to(roomId).emit('state', {
      players: room.players,
      units: room.units,
      buildings: room.buildings,
      resources: room.resources,
      projectiles: room.projectiles,
      particles: room.particles,
      shockwaves: room.shockwaves
    });
  }
}, 1000 / TICK_RATE);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`World War RTS Server running on port ${PORT}`);
});
