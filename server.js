const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

/* Файлы раздаём из корня проекта: index.html лежит рядом с server.js */
app.use(express.static(__dirname));

/* ---------- Сохранение сада на диск ---------- */
const DATA_FILE = path.join(__dirname, 'garden-data.json');

function loadPlants() {
  try {
    const obj = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (Array.isArray(obj.plants)) return obj.plants;
  } catch (e) { /* файла ещё нет — начинаем с пустого сада */ }
  return [];
}

let saveTimer = null;
function savePlants() {
  if (saveTimer) return;
  saveTimer = setTimeout(function() {
    saveTimer = null;
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify({ plants: plants }));
    } catch (e) { /* диск занят — попробуем позже */ }
  }, 3000);
}

/* ---------- Данные мира ---------- */
const CROPS = {
  carrot:{grow:12}, cucumber:{grow:20}, tomato:{grow:28},
  pumpkin:{grow:40}, pepper:{grow:60}, dragon:{grow:120},
  apple:{grow:240}, eggplant:{grow:90}
};
const CROP_KEYS = Object.keys(CROPS);
const CROP_NAMES_RU = {
  carrot:'морковь', cucumber:'огурец', tomato:'помидор',
  pumpkin:'тыква', pepper:'перец', dragon:'драгон фрукт',
  apple:'яблоня', eggplant:'баклажан'
};
const CROP_ALIASES = {
  'carrot':'carrot', 'морковь':'carrot', 'морковка':'carrot', '1':'carrot',
  'cucumber':'cucumber', 'огурец':'cucumber', 'огурцы':'cucumber', '2':'cucumber',
  'tomato':'tomato', 'помидор':'tomato', 'помидоры':'tomato', '3':'tomato',
  'pumpkin':'pumpkin', 'тыква':'pumpkin', 'тыквы':'pumpkin', '4':'pumpkin',
  'pepper':'pepper', 'перец':'pepper', 'перцы':'pepper', '5':'pepper',
  'dragon':'dragon', 'драгон фрукт':'dragon', 'драгон':'dragon',
  'фрукт':'dragon', 'драгонфрукт':'dragon', '6':'dragon',
  'apple':'apple', 'яблоко':'apple', 'яблоня':'apple', 'яблони':'apple', '7':'apple',
  'eggplant':'eggplant', 'баклажан':'eggplant', 'баклажаны':'eggplant', '8':'eggplant'
};

const GIANT_CHANCE = 0.001;
const GIANT_MULT = 15;
const GIANT_SCALE = 5.0;
const GIANT_MIN_DIST = 3.5;

const APPLE_MAX = 5;
const APPLE_REGROW = 60;

const NAMES = ['ФермерЖан','Клубника77','МорковныйБосс','Огурец2007','ТыквенныйЦарь','Садовник_pro','КапустаXXL','АгрономВаня'];

const SIZE_SCALES = [0.7, 0.9, 1.1, 1.3, 1.5];

const MAX_PLANTS = 60;
const MAX_PER_ZONE = 20;
const MIN_DIST = 1.3;
const FIELD = { halfX: 7.4, zMin: -2.4, zMax: 6.4 };

let plants = loadPlants();
const players = new Map();
const pendingBanned = [];

/* ---------- Дождь ---------- */
const RAIN_EVERY = 300;
const RAIN_LEN = 45;
let rainOn = false;
let rainTimer = RAIN_EVERY;

/* ---------- Скорость времени (админка) ---------- */
const SPEEDS = [1, 2, 3, 5, 10];
let timeScale = 1;

/* ---------- РАДУЖНЫЙ ЭВЕНТ: включается только кнопкой админа ---------- */
let rainbowOn = false;

/* ---------- БАН СЕРВЕРА ---------- */
const BAN_SECONDS = 15;
let bannedUntil = 0;

/* ---------- РЫНОК: общий для всех ---------- */
const MARKET_REFRESH_MS = 120000;
const MARKET_MULTS = [1, 2, 5, 10];
const START_STOCK = { carrot:4, cucumber:1, tomato:0, pumpkin:0, pepper:1,
  dragon:1, apple:0, eggplant:0 };
/* Каждое 3-е обновление рынка — +2 яблони в сток */
const APPLE_EVERY_N = 3;
const APPLE_BONUS = 2;
/* Каждое 5-е обновление рынка — +2 баклажана в сток */
const EGGPLANT_EVERY_N = 5;
const EGGPLANT_BONUS = 2;
let marketStock = {...START_STOCK};
let marketMult = 1;
let marketTimer = MARKET_REFRESH_MS;
let firstRefreshDone = false;
let refreshCount = 0;

function marketSnapshot() {
  return { stock: marketStock, timer: Math.max(0, Math.round(marketTimer/1000)), mult: marketMult };
}
function refreshMarket() {
  marketStock.carrot   = firstRefreshDone ? Math.floor(Math.random() * 18) : 6;
  marketStock.cucumber = Math.floor(Math.random() * 19);
  marketStock.tomato   = Math.floor(Math.random() * 16);
  marketStock.pumpkin  = Math.floor(Math.random() * 11);
  marketStock.pepper   = Math.floor(Math.random() * 8);
  marketStock.dragon   = Math.floor(Math.random() * 5);
  marketStock.apple    = Math.floor(Math.random() * 4);
  marketStock.eggplant = Math.floor(Math.random() * 7);
  firstRefreshDone = true;
  refreshCount++;
  /* Каждое 3-е обновление: +2 яблони (гарантия, поверх случайного) */
  if (refreshCount % APPLE_EVERY_N === 0) {
    marketStock.apple += APPLE_BONUS;
  }
  /* Каждое 5-е обновление: +2 баклажана (гарантия, поверх случайного) */
  if (refreshCount % EGGPLANT_EVERY_N === 0) {
    marketStock.eggplant += EGGPLANT_BONUS;
  }
  marketTimer = MARKET_REFRESH_MS;
  broadcast({ type:'market', ...marketSnapshot(), changed:true });
}

/* Имя админа — glavar_001 */
function isAdminName(n) { return (n || '').trim().toLowerCase() === 'glavar_001'; }
function validName(n) {
  n = (n || '').trim();
  return /^[A-Za-zА-Яа-яЁё0-9_]{2,14}$/.test(n) ? n : null;
}

/* rb — радужная мутация, apples — только у яблони */
function snapshotPlants() {
  return plants.map(function(p) {
    if (!p) return null;
    const out = { crop:p.crop, zone:p.zone, x:p.x, z:p.z, t:p.t, grown:p.grown,
      si:p.si, size:p.size, rb:!!p.rb };
    if (p.crop === 'apple') out.apples = p.apples || 0;
    return out;
  });
}

/* ---------- Скины ---------- */
const SKINS = [
  {shirt:0xe53935, pants:0x37474f, skin:0xf3c79f, hat:'none'},
  {shirt:0x1e88e5, pants:0x263238, skin:0xffdab9, hat:'cap'},
  {shirt:0x43a047, pants:0x4e342e, skin:0xd7a06b, hat:'straw'},
  {shirt:0xfdd835, pants:0x37474f, skin:0xf3c79f, hat:'none'},
  {shirt:0x8e24aa, pants:0x263238, skin:0x8d5524, hat:'cap'},
  {shirt:0x00897b, pants:0x3e2723, skin:0xffdab9, hat:'straw'},
  {shirt:0xf06292, pants:0x37474f, skin:0xd7a06b, hat:'none'},
  {shirt:0x5c6bc0, pants:0x263238, skin:0xf3c79f, hat:'cap'},
  {shirt:0xff7043, pants:0x4e342e, skin:0x8d5524, hat:'straw'},
  {shirt:0x00acc1, pants:0x37474f, skin:0xffdab9, hat:'none'},
];

wss.on('connection', function(ws) {
  ws.isAlive = true;
  ws.on('pong', function() { ws.isAlive = true; });

  /* ---------- БАН: соединение ставится в очередь до конца бана ---------- */
  if (Date.now() < bannedUntil) {
    const left = Math.ceil((bannedUntil - Date.now()) / 1000);
    try {
      ws.send(JSON.stringify({ type:'banned',
        msg:'🚫 Сервер забанен админом! Ожидание: ' + left + ' сек', left:left }));
    } catch(e) {}
    let adminChecked = false;
    ws.on('message', function(data) {
      if (adminChecked) return;
      adminChecked = true;
      let mm = null;
      try { mm = JSON.parse(data.toString()); } catch(e) { return; }
      if (mm && mm.type === 'hello' && isAdminName(mm.name)) {
        const i = pendingBanned.indexOf(ws);
        if (i !== -1) pendingBanned.splice(i, 1);
        if (ws.readyState === WebSocket.OPEN) setupConnection(ws);
      }
    });
    pendingBanned.push(ws);
    return;
  }

  setupConnection(ws);
});

function setupConnection(ws) {
  const id = Math.random().toString(36).slice(2, 11);
  const name = NAMES[Math.floor(Math.random()*NAMES.length)] + Math.floor(Math.random()*90 + 10);
  const skinIdx = Math.floor(Math.random() * SKINS.length);
  players.set(id, {
    id: id, name: name, admin: isAdminName(name), ws: ws, skin: skinIdx,
    x: Math.round((Math.random()*16 - 8) * 10) / 10,
    y: 0,
    z: Math.round((10 + Math.random()*6) * 10) / 10,
    rotY: 0
  });

  ws.send(JSON.stringify({
    type: 'welcome',
    id: id,
    name: name,
    admin: isAdminName(name),
    skin: skinIdx,
    plants: snapshotPlants(),
    rain: rainOn,
    speed: timeScale,
    rainbow: rainbowOn,
    market: marketSnapshot()
  }));

  players.forEach(function(op) {
    if (op.id !== id) {
      ws.send(JSON.stringify({ type:'player_join', id:op.id, name:op.name, admin:op.admin,
        skin:op.skin, x:op.x, y:op.y, z:op.z, rotY:op.rotY }));
    }
  });
  const me = players.get(id);
  broadcast({ type:'player_join', id:id, name:me.name, admin:me.admin, skin:me.skin,
    x:me.x, y:me.y, z:me.z, rotY:me.rotY });

  ws.on('message', function(data) {
    let m = null;
    try { m = JSON.parse(data.toString()); } catch(e) { return; }
    if (!m) return;
    const p = players.get(id);
    if (!p) return;

    if (m.type === 'move') {
      p.x = m.x; p.y = m.y; p.z = m.z; p.rotY = m.rotY;
      broadcastExcept(ws, { type:'player_move', id:id, x:p.x, y:p.y, z:p.z, rotY:p.rotY });
      return;
    }

    if (m.type === 'setname') {
      const n = validName(m.name);
      if (!n) { ws.send(JSON.stringify({ type:'err', msg:'Имя: 2–14 букв и цифр' })); return; }
      p.name = n;
      p.admin = isAdminName(n);
      broadcast({ type:'rename', id:id, name:n, admin:p.admin });
      return;
    }

    if (m.type === 'plant') {
      if (!CROPS[m.crop]) return;
      if (typeof m.x !== 'number' || typeof m.z !== 'number') return;
      const zone = m.x < 0 ? 0 : 1;
      const cx = zone === 0 ? -11 : 11;
      if (m.x < cx - FIELD.halfX || m.x > cx + FIELD.halfX ||
          m.z < FIELD.zMin || m.z > FIELD.zMax) {
        ws.send(JSON.stringify({ type:'err', msg:'Целься в грядку! 🌱' }));
        return;
      }
      let count = 0;
      for (const other of plants) {
        if (!other) continue;
        if (other.zone !== zone) continue;
        count++;
        if (Math.hypot(other.x - m.x, other.z - m.z) < MIN_DIST) {
          ws.send(JSON.stringify({ type:'err', msg:'Слишком близко к другому растению 🌱' }));
          return;
        }
      }
      if (count >= MAX_PER_ZONE) {
        ws.send(JSON.stringify({ type:'err', msg:'На этом поле больше нет места 🚫' }));
        return;
      }
      const isGiant = Math.random() < GIANT_CHANCE;
      const si = isGiant ? 5 : Math.floor(Math.random() * SIZE_SCALES.length);
      const scale = isGiant ? GIANT_SCALE : SIZE_SCALES[si];
      const entry = { crop:m.crop, zone:zone, x:Math.round(m.x*100)/100,
        z:Math.round(m.z*100)/100, t:0, grown:false, si:si, size:scale,
        giant:isGiant, rb:false };
      if (m.crop === 'apple') { entry.apples = 0; entry.appleT = 0; }
      let idx = plants.findIndex(function(pl) { return !pl; });
      if (idx === -1) {
        if (plants.length >= MAX_PLANTS) {
          ws.send(JSON.stringify({ type:'err', msg:'Сад переполнен 🚫' }));
          return;
        }
        idx = plants.length;
        plants.push(entry);
      } else {
        plants[idx] = entry;
      }
      savePlants();
      broadcast({ type:'plant_ok', idx:idx, plant:snapshotPlants()[idx], by:id });
      return;
    }

    if (m.type === 'harvest') {
      const i = Math.floor(m.idx);
      if (!(i >= 0 && i < plants.length)) return;
      const st = plants[i];
      if (!st) return;
      const rb = !!st.rb || rainbowOn;

      if (st.crop === 'apple') {
        if (!st.grown) {
          ws.send(JSON.stringify({ type:'err', msg:'Дерево ещё растёт… 🌳' }));
          return;
        }
        if (!st.apples || st.apples <= 0) {
          ws.send(JSON.stringify({ type:'err', msg:'Яблоки ещё не выросли ⏳' }));
          return;
        }
        st.apples--;
        savePlants();
        ws.send(JSON.stringify({ type:'harvest_ok', crop:'apple', si:st.si,
          rb:rb, apples:st.apples }));
        broadcast({ type:'plot_upd', idx:i, plant:snapshotPlants()[i] });
        return;
      }

      if (!st.grown) { ws.send(JSON.stringify({ type:'err', msg:'Ещё растёт…' })); return; }
      const crop = st.crop, si = st.si;
      plants[i] = null;
      savePlants();
      ws.send(JSON.stringify({ type:'harvest_ok', crop:crop, si:si, rb:rb }));
      broadcast({ type:'plot_del', idx:i, by:id });
      return;
    }

    if (m.type === 'buy') {
      const key = CROP_KEYS.indexOf(m.crop) >= 0 ? m.crop : null;
      if (!key) return;
      const PRICE = { carrot:5, cucumber:12, tomato:25, pumpkin:60, pepper:100,
        dragon:350, apple:450, eggplant:550 };
      if (marketStock[key] <= 0) {
        ws.send(JSON.stringify({ type:'err', msg:'Семена закончились! Жди обновления рынка ⏳' }));
        return;
      }
      if (typeof m.coins !== 'number' || m.coins < PRICE[key]) {
        ws.send(JSON.stringify({ type:'err', msg:'Не хватает монет! 🪙' }));
        return;
      }
      marketStock[key]--;
      ws.send(JSON.stringify({ type:'buy_ok', crop:key, price:PRICE[key],
        coins:m.coins - PRICE[key] }));
      broadcast({ type:'market', ...marketSnapshot() });
      return;
    }

    if (!p.admin) return;

    if (m.type === 'admin_give') {
      const nick = (m.name || '').trim().toLowerCase();
      let target = null;
      players.forEach(function(pl) {
        if (pl.name.toLowerCase() === nick) target = pl;
      });
      if (!target) {
        ws.send(JSON.stringify({ type:'err', msg:'Игрок «' + (m.name || '') + '» не найден' }));
        return;
      }
      target.ws.send(JSON.stringify({ type:'coins_add', amount:50 }));
      ws.send(JSON.stringify({ type:'notice', msg:'👑 +50 монет игроку ' + target.name }));
      return;
    }

    /* ---------- БЕСКОНЕЧНЫЕ ДЕНЬГИ: +999999 игроку по нику ---------- */
    if (m.type === 'admin_give_inf') {
      const nick = (m.name || '').trim().toLowerCase();
      let target = null;
      players.forEach(function(pl) {
        if (pl.name.toLowerCase() === nick) target = pl;
      });
      if (!target) {
        ws.send(JSON.stringify({ type:'err', msg:'Игрок «' + (m.name || '') + '» не найден' }));
        return;
      }
      const amount = 999999;
      target.ws.send(JSON.stringify({ type:'coins_add', amount:amount }));
      ws.send(JSON.stringify({ type:'notice',
        msg:'👑 Игроку ' + target.name + ' выдано ' + amount + ' монет! 💸' }));
      return;
    }

    /* ---------- СБРОС ПРОГРЕССА ИГРОКУ ПО НИКУ ---------- */
    if (m.type === 'admin_reset_player') {
      const nick = (m.name || '').trim().toLowerCase();
      let target = null;
      players.forEach(function(pl) {
        if (pl.name.toLowerCase() === nick) target = pl;
      });
      if (!target) {
        ws.send(JSON.stringify({ type:'err', msg:'Игрок «' + (m.name || '') + '» не найден' }));
        return;
      }
      target.ws.send(JSON.stringify({ type:'reset_progress' }));
      ws.send(JSON.stringify({ type:'notice',
        msg:'👑 Прогресс игрока ' + target.name + ' сброшен 🗑' }));
      return;
    }

    if (m.type === 'admin_add_stock') {
      const key = CROP_KEYS.indexOf(m.crop) >= 0 ? m.crop : null;
      if (!key) {
        ws.send(JSON.stringify({ type:'err', msg:'Неизвестная культура' }));
        return;
      }
      const n = 5;
      marketStock[key] = (marketStock[key] || 0) + n;
      broadcast({ type:'market', ...marketSnapshot() });
      broadcast({ type:'notice',
        msg:'👑 Админ добавил в сток: ' + CROP_NAMES_RU[key] + ' ×' + n });
      return;
    }

    if (m.type === 'admin_clear') {
      const z = Math.floor(m.zone);
      if (z !== 0 && z !== 1) return;
      for (let i = 0; i < plants.length; i++) {
        if (plants[i] && plants[i].zone === z) plants[i] = null;
      }
      savePlants();
      broadcast({ type:'plots', list: snapshotPlants() });
      broadcast({ type:'notice', msg:'👑 Админ очистил поле ' + (z + 1) });
      return;
    }

    if (m.type === 'admin_grow') {
      for (let i = 0; i < plants.length; i++) {
        if (plants[i]) {
          plants[i].t = CROPS[plants[i].crop].grow;
          plants[i].grown = true;
          if (plants[i].crop === 'apple') {
            plants[i].apples = APPLE_MAX;
            plants[i].appleT = 0;
          }
        }
      }
      savePlants();
      broadcast({ type:'plots', list: snapshotPlants() });
      broadcast({ type:'notice', msg:'👑 Все растения выросли моментально' });
      return;
    }

    if (m.type === 'admin_speed') {
      const v = Math.floor(m.v);
      if (SPEEDS.indexOf(v) === -1) return;
      timeScale = v;
      broadcast({ type:'speed', v:v });
      broadcast({ type:'notice',
        msg: v > 1 ? '👑 Админ ускорил время: ×' + v : '👑 Время снова обычное' });
      return;
    }

    if (m.type === 'admin_market') {
      const v = Math.floor(m.v);
      if (MARKET_MULTS.indexOf(v) === -1) return;
      marketMult = v;
      broadcast({ type:'market', ...marketSnapshot() });
      broadcast({ type:'notice',
        msg: v > 1 ? '👑 Админ ускорил магазин: ×' + v : '👑 Магазин снова обычный' });
      return;
    }

    if (m.type === 'admin_rainbow') {
      rainbowOn = !!m.on;
      broadcast({ type:'rainbow', on:rainbowOn });
      broadcast({ type:'notice',
        msg: rainbowOn ? '🌈 РАДУЖНЫЙ ЭВЕНТ! Урожай радужный, продажа ×5' : '🌈 Радужный эвент закончился' });
      return;
    }

    if (m.type === 'admin_rainbow_partial') {
      const z0 = [], z1 = [];
      for (let i = 0; i < plants.length; i++) {
        if (!plants[i]) continue;
        if (plants[i].rb) continue;
        if (plants[i].zone === 0) z0.push(i); else z1.push(i);
      }
      function take(arr, n) {
        const picked = [];
        for (let k = 0; k < n && arr.length; k++) {
          const j = Math.floor(Math.random() * arr.length);
          picked.push(arr.splice(j, 1)[0]);
        }
        return picked;
      }
      const chosen = take(z0, 1).concat(take(z1, 2));
      if (!chosen.length) {
        ws.send(JSON.stringify({ type:'err',
          msg:'На полях нет растений для мутации 🌱' }));
        return;
      }
      for (const i of chosen) plants[i].rb = true;
      savePlants();
      broadcast({ type:'plots', list: snapshotPlants() });
      broadcast({ type:'notice',
        msg:'👑 Админ мутировал ' + chosen.length + ' растени' +
            (chosen.length === 1 ? 'е' : 'й') + ' в РАДУЖНЫЕ! 🌈 Продажа ×5' });
      return;
    }

    if (m.type === 'admin_chat') {
      const text = (m.text || '').toString().trim().slice(0, 200);
      if (!text) return;
      broadcast({ type:'admin_chat', from:p.name, text:text });
      return;
    }

    if (m.type === 'admin_spawn_giant') {
      const raw = (m.name || '').toString().trim().toLowerCase().replace(/\s+/g, ' ');
      const cropKey = CROP_ALIASES[raw];
      if (!cropKey) {
        ws.send(JSON.stringify({ type:'err',
          msg:'Не понял растение. Пиши: морковь, огурец, помидор, тыква, перец, драгон фрукт, яблоко или баклажан' }));
        return;
      }
      const fzone = (m.zone === 0 || m.zone === 1) ? Math.floor(m.zone) : (Math.random() < 0.5 ? 0 : 1);
      const cx = fzone === 0 ? -11 : 11;
      let fx = cx, fz = (FIELD.zMin + FIELD.zMax) / 2, found = false;
      for (let tries = 0; tries < 120; tries++) {
        const x = cx + (Math.random()*2 - 1) * (FIELD.halfX - 0.6);
        const zz = FIELD.zMin + Math.random() * (FIELD.zMax - FIELD.zMin);
        let free = true;
        for (const other of plants) {
          if (!other || other.zone !== fzone) continue;
          if (Math.hypot(other.x - x, other.z - zz) < GIANT_MIN_DIST) { free = false; break; }
        }
        if (free) { fx = x; fz = zz; found = true; break; }
      }
      const entry = { crop:cropKey, zone:fzone, x:Math.round(fx*100)/100,
        z:Math.round(fz*100)/100, t:CROPS[cropKey].grow, grown:true,
        si:5, size:GIANT_SCALE, giant:true, rb:false };
      if (cropKey === 'apple') { entry.apples = APPLE_MAX; entry.appleT = 0; }
      let idx = plants.findIndex(function(pl) { return !pl; });
      if (idx === -1) {
        if (plants.length >= MAX_PLANTS) {
          ws.send(JSON.stringify({ type:'err', msg:'Сад переполнен 🚫' }));
          return;
        }
        idx = plants.length;
        plants.push(entry);
      } else {
        plants[idx] = entry;
      }
      savePlants();
      broadcast({ type:'plant_ok', idx:idx, plant:snapshotPlants()[idx], by:id });
      broadcast({ type:'notice',
        msg:'👑 Админ заспавнил ОГРОМНУЮ ' + CROP_NAMES_RU[cropKey] +
            ' на поле ' + (fzone + 1) + '! 🌟' });
      return;
    }

    if (m.type === 'admin_kick') {
      const adminName = p.name;
      bannedUntil = Date.now() + BAN_SECONDS * 1000;
      broadcast({ type:'notice',
        msg:'👑 Админ ' + adminName + ' забанил сервер на ' + BAN_SECONDS + ' сек!' });
      let kickedCount = 0;
      players.forEach(function(pl) {
        if (pl.id === id) return;
        if (pl.ws.readyState === WebSocket.OPEN) {
          const left = Math.ceil((bannedUntil - Date.now()) / 1000);
          try {
            pl.ws.send(JSON.stringify({ type:'kick',
              msg:'👑 Админ ' + adminName + ' забанил сервер на ' + BAN_SECONDS + ' сек!',
              left:left }));
            setTimeout(function() { try { pl.ws.close(); } catch(e) {} }, 400);
            kickedCount++;
          } catch(e) {}
        }
      });
      ws.send(JSON.stringify({ type:'notice',
        msg:'👑 Ты забанил сервер. Игроков выкинуто: ' + kickedCount }));
      return;
    }
  });

  ws.on('close', function() {
    players.delete(id);
    broadcastExcept(ws, { type:'player_leave', id:id });
  });
}

function broadcastExcept(ws, msg) {
  const s = JSON.stringify(msg);
  wss.clients.forEach(function(client) {
    if (client !== ws && client.readyState === WebSocket.OPEN) client.send(s);
  });
}
function broadcast(msg) {
  const s = JSON.stringify(msg);
  wss.clients.forEach(function(client) {
    if (client.readyState === WebSocket.OPEN) client.send(s);
  });
}

setInterval(function() {
  rainTimer -= 1;
  if (rainOn) {
    if (rainTimer <= 0) { rainOn = false; rainTimer = RAIN_EVERY; broadcast({ type:'rain', on:false }); }
  } else {
    if (rainTimer <= 0) { rainOn = true; rainTimer = RAIN_LEN; broadcast({ type:'rain', on:true }); }
  }

  const mult = (rainOn ? 2 : 1) * timeScale;
  let changed = false;
  for (let i = 0; i < plants.length; i++) {
    const st = plants[i];
    if (!st) continue;
    if (!st.grown) {
      st.t += mult;
      if (st.t >= CROPS[st.crop].grow) { st.t = CROPS[st.crop].grow; st.grown = true; }
      changed = true;
      continue;
    }
    if (st.crop === 'apple' && (st.apples || 0) < APPLE_MAX) {
      st.appleT = (st.appleT || 0) + mult;
      if (st.appleT >= APPLE_REGROW) {
        st.appleT = 0;
        st.apples = (st.apples || 0) + 1;
        changed = true;
      }
    }
  }
  if (changed) {
    broadcast({ type:'plots', list: snapshotPlants() });
    savePlants();
  }

  marketTimer -= 1000 * marketMult;
  if (marketTimer <= 0) refreshMarket();
  else broadcast({ type:'market', ...marketSnapshot() });

  if (pendingBanned.length) {
    if (Date.now() >= bannedUntil) {
      const toSetup = pendingBanned.splice(0, pendingBanned.length);
      for (const pw of toSetup) {
        if (pw.readyState === WebSocket.OPEN) setupConnection(pw);
      }
    } else {
      const left = Math.ceil((bannedUntil - Date.now()) / 1000);
      const bs = JSON.stringify({ type:'banned',
        msg:'🚫 Сервер забанен админом! Ожидание: ' + left + ' сек', left:left });
      for (const pw of pendingBanned) {
        if (pw.readyState === WebSocket.OPEN) {
          try { pw.send(bs); } catch(e) {}
        }
      }
    }
  }
}, 1000);

setInterval(function() {
  const list = [];
  players.forEach(function(p) {
    list.push({ id:p.id, name:p.name, admin:p.admin, skin:p.skin, x:p.x, y:p.y, z:p.z, rotY:p.rotY });
  });
  broadcast({ type:'players', list:list });
}, 5000);

setInterval(function() {
  wss.clients.forEach(function(client) {
    if (client.readyState === WebSocket.OPEN) {
      if (client.isAlive === false) client.terminate();
      else { client.isAlive = false; client.ping(); }
    }
  });
  for (let i = pendingBanned.length - 1; i >= 0; i--) {
    if (pendingBanned[i].readyState !== WebSocket.OPEN) pendingBanned.splice(i, 1);
  }
}, 30000);

process.on('SIGINT', function() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify({ plants: plants }));
  } catch (e) {}
  process.exit(0);
});

/* Порт берём из окружения: на Render его задаёт платформа,
   локально работает старый добрый 3000 */
const PORT = process.env.PORT || 3000;
server.listen(PORT, function() {
  console.log('Сервер запущен на порту ' + PORT);
  console.log('Имя админа: glavar_001');
});
