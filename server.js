
"use strict";

const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 10000;

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 5;
const ROOM_CODE_LENGTH = 5;
const TICK_RATE = 100;

const MAX_ATTEMPTS = 5;
const MIN_PERFECTION = 50;
const IMITATION_COOLDOWN = 1500;

const PLAYER_SPEED_LIMIT = 8;
const PLAYER_VERTICAL_SPEED_LIMIT = 18;

const FARMER_WALK_SPEED = 1.6;
const FARMER_RUN_SPEED = 5.2;
const FARMER_RUN_DISTANCE = 8.0;
const FARMER_VISION_DISTANCE = 14;
const FARMER_VISION_ANGLE = 100;
const FARMER_CATCH_DISTANCE = 1.6;

const FARMER_GROUND_HEIGHT = 2.409;
const BREAD_PICKUP_DISTANCE = 3.0;

const MAP_MIN = -55;
const MAP_MAX = 55;

const PLAYER_SPAWN = { x: 0, y: 2.06 };
const PLAYER_HEIGHT_SPAWN = 2.374;

const FARMER_SPAWN = { x: 4.519, y: -20 };
const FARMER_HEIGHT = FARMER_GROUND_HEIGHT;

const MIN_PLAYER_HEIGHT = -10;
const MAX_PLAYER_HEIGHT = 30;

const MAX_MESSAGE_LENGTH = 12000;
const MAX_CHAT_LENGTH = 240;

const POSITION_BROADCAST_INTERVAL = 100;
const STATE_BROADCAST_INTERVAL = 500;

const PATROL_POINTS = [
    { x: 4.519, y: -20 },
    { x: 15, y: -12 },
    { x: 20, y: 5 },
    { x: 8, y: 20 },
    { x: -12, y: 18 },
    { x: -25, y: 5 },
    { x: -20, y: -15 },
    { x: -5, y: -25 }
];

const BREAD_HIDEOUTS = [
    { id: "celeiro", name: "Celeiro", x: 10, y: -15 },
    { id: "curral", name: "Curral", x: -25, y: -20 },
    { id: "terreno", name: "Terreno", x: 25, y: 25 },
    { id: "arvore", name: "Atrás de uma árvore", x: -35, y: 30 }
];

const ANIMALS = [
    "vaca",
    "galinha",
    "cachorro",
    "porco",
    "ovelha",
    "cavalo"
];

const rooms = new Map();
const clients = new Map();


// ==========================================
// HTTP
// ==========================================

const server = http.createServer((req, res) => {
    if (req.url === "/" || req.url === "/health") {
        res.writeHead(200, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store"
        });

        res.end(JSON.stringify({
            status: "online",
            game: "Imite ou Morra",
            players: clients.size,
            rooms: rooms.size,
            min_players: MIN_PLAYERS,
            max_players: MAX_PLAYERS,
            max_attempts: MAX_ATTEMPTS,
            min_perfection: MIN_PERFECTION,
            approval_rule: "percentage >= 50",
            failed_imitation_eliminates: false,
            failed_players_can_win: true,
            round_advances_when_all_audio_finished: true,
            bread_auto_pickup: true,
            bread_pickup_distance: BREAD_PICKUP_DISTANCE,
            bread_individual_pickup: true,
            rematch_enabled: true,
            lobby_chat_enabled: true,
            animals: ANIMALS
        }));

        return;
    }

    res.writeHead(404);
    res.end("Not Found");
});

const wss = new WebSocket.Server({
    server,
    maxPayload: MAX_MESSAGE_LENGTH
});


// ==========================================
// UTILITÁRIOS
// ==========================================

function createId() {
    return crypto.randomUUID();
}

function randomItem(array) {
    return array[Math.floor(Math.random() * array.length)];
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

function sanitizeName(name) {
    if (typeof name !== "string") {
        return "Jogador";
    }

    name = name.trim();

    return name ? name.substring(0, 20) : "Jogador";
}

function send(socket, data) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
        return false;
    }

    try {
        socket.send(JSON.stringify(data));
        return true;
    } catch (error) {
        console.error("Erro ao enviar:", error.message);
        return false;
    }
}

function sendError(socket, message) {
    send(socket, {
        type: "error",
        message
    });
}

function broadcast(room, data) {
    if (!room) return;

    const message = JSON.stringify(data);

    for (const player of room.players.values()) {
        if (player.socket.readyState !== WebSocket.OPEN) {
            continue;
        }

        try {
            player.socket.send(message);
        } catch (error) {
            console.error("Erro no broadcast:", error.message);
        }
    }
}

function getRoomPlayer(room, id) {
    return room.players.get(id) || null;
}

function getActivePlayers(room) {
    return Array.from(room.players.values()).filter(
        player => !player.dead && !player.won
    );
}

function getPublicPlayer(player) {
    return {
        id: player.id,
        player_id: player.id,
        name: player.name,

        x: player.x,
        y: player.y,
        z: player.height,
        height: player.height,

        moving: player.moving,
        running: player.running,
        jumping: player.jumping,
        rotation_y: player.rotationY,

        dead: player.dead,
        won: player.won,

        imitation: player.imitation,
        suspicion: player.suspicion,

        attempts_left: player.attemptsLeft,
        attempts_used: player.attemptsUsed,

        passed_round: player.passedRound,
        audio_finished: player.audioFinished
    };
}

function getPublicFarmer(room) {
    const farmer = room.farmer;

    return {
        x: farmer.x,
        y: farmer.y,
        z: farmer.height,
        height: farmer.height,

        vertical_velocity: 0,

        target_id: farmer.targetId,
        mode: farmer.mode,
        rotation_y: farmer.rotationY,

        investigating: farmer.mode === "chasing"
    };
}


// ==========================================
// PÃO INDIVIDUAL
// ==========================================

function sortearEsconderijoPao() {
    const spot = randomItem(BREAD_HIDEOUTS);

    return {
        x: spot.x,
        y: spot.y,
        hideout: spot.id,
        hideout_name: spot.name,

        // Cada jogador coleta individualmente.
        takenBy: []
    };
}

function getPublicBread(room) {
    if (!room.bread) {
        return null;
    }

    return {
        x: room.bread.x,
        y: room.bread.y,
        hideout: room.bread.hideout,
        hideout_name: room.bread.hideout_name,

        // Envia uma cópia para não expor o array interno.
        takenBy: Array.isArray(room.bread.takenBy)
            ? [...room.bread.takenBy]
            : []
    };
}

function playerAlreadyTookBread(room, player) {
    if (!room.bread || !Array.isArray(room.bread.takenBy)) {
        return false;
    }

    return room.bread.takenBy.includes(player.id);
}

function sortearNovoPao(room) {
    room.bread = sortearEsconderijoPao();

    broadcast(room, {
        type: "bread_spawned",
        bread: getPublicBread(room),
        message: "O pão foi escondido em algum lugar da fazenda!"
    });
}


// ==========================================
// ESTADO DA SALA
// ==========================================

function getRoomState(room) {
    const activePlayers = getActivePlayers(room);

    return {
        code: room.code,
        status: room.status,
        host_id: room.hostId,

        players: Array.from(room.players.values()).map(getPublicPlayer),

        farmer: getPublicFarmer(room),
        bread: getPublicBread(room),

        current_animal: room.currentAnimal,
        round: room.round,

        active_players: activePlayers.length,

        audio_finished_players: activePlayers.filter(
            player => player.audioFinished
        ).length,

        passed_players: activePlayers.filter(
            player => player.passedRound
        ).length
    };
}

function sendRoomState(room) {
    broadcast(room, {
        type: "room_state",
        ...getRoomState(room)
    });
}

function broadcastPositions(room) {
    if (room.status !== "playing") return;

    broadcast(room, {
        type: "positions_updated",
        players: Array.from(room.players.values()).map(getPublicPlayer)
    });

    broadcast(room, {
        type: "farmer_position",
        ...getPublicFarmer(room)
    });
}


// ==========================================
// SALAS
// ==========================================

function createRoomData(code) {
    return {
        code,
        status: "waiting",

        players: new Map(),
        hostId: null,

        lastTick: Date.now(),
        lastPositionBroadcastAt: 0,
        lastStateBroadcastAt: 0,

        currentAnimal: "",
        round: 0,

        farmer: {
            x: FARMER_SPAWN.x,
            y: FARMER_SPAWN.y,
            height: FARMER_HEIGHT,
            verticalVelocity: 0,

            targetId: null,
            mode: "walking",
            rotationY: 0,

            patrolIndex: 0,
            directionX: 0,
            directionY: -1
        },

        bread: {
            x: 0,
            y: 0,
            hideout: "",
            hideout_name: "",
            takenBy: []
        }
    };
}

function createRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    let code;

    do {
        code = "";

        for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
            code += chars[Math.floor(Math.random() * chars.length)];
        }
    } while (rooms.has(code));

    return code;
}

function addPlayer(room, socket, playerName) {
    if (room.players.size >= MAX_PLAYERS) {
        send(socket, { type: "room_full" });
        sendError(socket, "Esta sala está cheia.");
        return null;
    }

    if (room.status !== "waiting") {
        sendError(socket, "A partida já começou.");
        return null;
    }

    const id = createId();

    const player = {
        id,
        name: sanitizeName(playerName),
        socket,

        x: PLAYER_SPAWN.x,
        y: PLAYER_SPAWN.y,
        height: PLAYER_HEIGHT_SPAWN,

        lastX: PLAYER_SPAWN.x,
        lastY: PLAYER_SPAWN.y,
        lastHeight: PLAYER_HEIGHT_SPAWN,

        moving: false,
        running: false,
        jumping: false,
        rotationY: 0,

        imitation: 0,
        suspicion: 0,

        attemptsLeft: MAX_ATTEMPTS,
        attemptsUsed: 0,

        passedRound: false,
        audioFinished: false,

        dead: false,
        won: false,

        lastImitationAt: 0,
        lastMoveAt: Date.now()
    };

    room.players.set(id, player);

    if (!room.hostId) {
        room.hostId = id;
    }

    clients.set(socket, {
        roomCode: room.code,
        playerId: id
    });

    socket.playerId = id;
    socket.roomCode = room.code;

    send(socket, {
        type: "connected",
        id,
        player_id: id
    });

    broadcast(room, {
        type: "player_joined",
        player: getPublicPlayer(player)
    });

    return player;
}

function createRoom(socket, playerName) {
    const code = createRoomCode();
    const room = createRoomData(code);

    rooms.set(code, room);

    const player = addPlayer(room, socket, playerName);

    if (!player) {
        rooms.delete(code);
        return;
    }

    send(socket, {
        type: "room_created",
        code,
        id: player.id,
        player_id: player.id,
        host: true
    });

    sendRoomState(room);
}

function joinRoom(socket, code, playerName) {
    if (typeof code !== "string") {
        sendError(socket, "Código inválido.");
        return;
    }

    code = code.trim().toUpperCase();

    if (code.length !== ROOM_CODE_LENGTH) {
        sendError(socket, "O código deve ter 5 caracteres.");
        return;
    }

    const room = rooms.get(code);

    if (!room) {
        sendError(socket, "Sala não encontrada.");
        return;
    }

    const player = addPlayer(room, socket, playerName);

    if (!player) return;

    send(socket, {
        type: "room_joined",
        code: room.code,
        id: player.id,
        player_id: player.id,
        host: player.id === room.hostId
    });

    sendRoomState(room);
}

function quickRoom(socket, playerName) {
    let selectedRoom = null;

    for (const room of rooms.values()) {
        if (
            room.status === "waiting" &&
            room.players.size < MAX_PLAYERS
        ) {
            selectedRoom = room;
            break;
        }
    }

    if (selectedRoom) {
        const player = addPlayer(selectedRoom, socket, playerName);

        if (!player) return;

        send(socket, {
            type: "quick_room_joined",
            code: selectedRoom.code,
            id: player.id,
            player_id: player.id,
            host: player.id === selectedRoom.hostId
        });

        sendRoomState(selectedRoom);
        return;
    }

    createRoom(socket, playerName);
}


// ==========================================
// PARTIDA E RODADAS
// ==========================================

function requestStartGame(socket, clientData) {
    if (!clientData) {
        sendError(socket, "Entre em uma sala primeiro.");
        return;
    }

    const room = rooms.get(clientData.roomCode);

    if (!room) {
        sendError(socket, "Sala não encontrada.");
        return;
    }

    const player = getRoomPlayer(room, clientData.playerId);

    if (!player) {
        sendError(socket, "Jogador não encontrado.");
        return;
    }

    if (room.status !== "waiting") {
        sendError(socket, "A sala ainda não está pronta para outra partida.");
        return;
    }

    if (room.hostId !== player.id) {
        sendError(socket, "Somente o anfitrião pode iniciar.");
        return;
    }

    if (room.players.size < MIN_PLAYERS) {
        sendError(socket, "São necessários pelo menos 2 jogadores.");
        return;
    }

    if (!startGame(room)) {
        sendError(socket, "Não foi possível iniciar.");
    }
}

function startGame(room) {
    if (
        room.status !== "waiting" ||
        room.players.size < MIN_PLAYERS ||
        room.players.size > MAX_PLAYERS
    ) {
        return false;
    }

    room.status = "playing";
    room.round = 0;

    Object.assign(room.farmer, {
        x: FARMER_SPAWN.x,
        y: FARMER_SPAWN.y,
        height: FARMER_HEIGHT,
        verticalVelocity: 0,

        targetId: null,
        mode: "walking",
        rotationY: 0,

        patrolIndex: 0,
        directionX: 0,
        directionY: -1
    });

    for (const player of room.players.values()) {
        player.dead = false;
        player.won = false;

        player.imitation = 0;
        player.suspicion = 0;

        player.attemptsLeft = MAX_ATTEMPTS;
        player.attemptsUsed = 0;

        player.passedRound = false;
        player.audioFinished = false;

        player.x = PLAYER_SPAWN.x;
        player.y = PLAYER_SPAWN.y;
        player.height = PLAYER_HEIGHT_SPAWN;

        player.lastX = player.x;
        player.lastY = player.y;
        player.lastHeight = player.height;

        player.moving = false;
        player.running = false;
        player.jumping = false;
        player.rotationY = 0;

        player.lastMoveAt = Date.now();
        player.lastImitationAt = 0;
    }

    room.lastTick = Date.now();
    room.lastPositionBroadcastAt = 0;
    room.lastStateBroadcastAt = 0;

    sortearNovoPao(room);
    iniciarNovaRodada(room, true);

    console.log(`[PARTIDA] Sala ${room.code} iniciou uma nova partida.`);

    return true;
}

function resetRoundPlayers(room) {
    for (const player of room.players.values()) {
        if (player.dead || player.won) continue;

        player.imitation = 0;
        player.suspicion = 0;

        player.attemptsLeft = MAX_ATTEMPTS;
        player.attemptsUsed = 0;

        player.passedRound = false;
        player.audioFinished = false;

        player.lastImitationAt = 0;
    }
}

function iniciarNovaRodada(room, primeiraRodada = false) {
    if (room.status !== "playing") return false;

    if (getActivePlayers(room).length === 0) {
        verificarFimDaPartida(room);
        return false;
    }

    room.round++;

    resetRoundPlayers(room);

    room.currentAnimal = randomItem(ANIMALS);

    room.farmer.targetId = null;
    room.farmer.mode = "walking";

    broadcast(room, {
        type: primeiraRodada ? "game_started" : "round_advanced",
        round: room.round,
        animal: room.currentAnimal,
        state: getRoomState(room)
    });

    broadcast(room, {
        type: "animal_sound",
        animal: room.currentAnimal,
        round: room.round
    });

    sendRoomState(room);
    broadcastPositions(room);

    console.log(
        `[RODADA] Sala ${room.code} iniciou a rodada ${room.round}: ${room.currentAnimal}`
    );

    return true;
}


/*
 * A rodada não exige que todos sejam aprovados.
 *
 * Cada jogador termina o áudio quando:
 * - consegue 50% ou mais; OU
 * - utiliza as cinco tentativas.
 *
 * Quem falhar continua vivo e pode pegar o pão.
 * O fazendeiro continua perseguindo quem não passou.
 */

function verificarFimDaRodada(room) {
    if (room.status !== "playing") return;

    const ativos = getActivePlayers(room);

    if (ativos.length === 0) {
        verificarFimDaPartida(room);
        return;
    }

    const todosTerminaramAudio = ativos.every(
        player => player.audioFinished
    );

    if (todosTerminaramAudio) {
        iniciarNovaRodada(room);
    }
}


// ==========================================
// FINALIZAR PARTIDA E LIBERAR REINÍCIO
// ==========================================

function verificarFimDaPartida(room) {
    if (room.status !== "playing") return;

    if (getActivePlayers(room).length > 0) {
        return;
    }

    const winners = Array.from(room.players.values())
        .filter(player => player.won)
        .map(player => ({
            id: player.id,
            name: player.name
        }));

    const todosForamCapturados = winners.length === 0;

    console.log(
        `[PARTIDA] Sala ${room.code}: partida finalizada.`
    );

    broadcast(room, {
        type: todosForamCapturados
            ? "all_players_caught"
            : "all_players_finished",

        winners,

        message: todosForamCapturados
            ? "Todos foram capturados."
            : "A partida terminou!",

        can_restart: true
    });

    room.status = "waiting";

    Object.assign(room.farmer, {
        x: FARMER_SPAWN.x,
        y: FARMER_SPAWN.y,
        height: FARMER_HEIGHT,
        verticalVelocity: 0,

        targetId: null,
        mode: "walking",
        rotationY: 0,

        patrolIndex: 0,
        directionX: 0,
        directionY: -1
    });

    room.bread = {
        x: 0,
        y: 0,
        hideout: "",
        hideout_name: "",
        takenBy: []
    };

    room.currentAnimal = "";
    room.round = 0;

    for (const player of room.players.values()) {
        player.dead = false;
        player.won = false;

        player.imitation = 0;
        player.suspicion = 0;

        player.attemptsLeft = MAX_ATTEMPTS;
        player.attemptsUsed = 0;

        player.passedRound = false;
        player.audioFinished = false;

        player.moving = false;
        player.running = false;
        player.jumping = false;

        player.x = PLAYER_SPAWN.x;
        player.y = PLAYER_SPAWN.y;
        player.height = PLAYER_HEIGHT_SPAWN;

        player.lastX = player.x;
        player.lastY = player.y;
        player.lastHeight = player.height;

        player.rotationY = 0;
        player.lastMoveAt = Date.now();
        player.lastImitationAt = 0;
    }

    room.lastTick = Date.now();
    room.lastPositionBroadcastAt = 0;
    room.lastStateBroadcastAt = 0;

    sendRoomState(room);

    console.log(
        `[SALA] ${room.code} voltou para WAITING. Pode iniciar novamente!`
    );
}


// ==========================================
// IMITAÇÃO
// ==========================================

function calcularSuspeita(percentage) {
    if (percentage <= 20) return 100;
    if (percentage <= 49) return 75;
    if (percentage <= 89) return 25;

    return 15;
}

function normalizarPorcentagem(valor) {
    if (
        typeof valor !== "number" ||
        !Number.isFinite(valor)
    ) {
        return null;
    }

    if (valor > 0 && valor <= 1) {
        valor *= 100;
    }

    return clamp(Math.round(valor), 0, 100);
}

function updateImitation(room, player, percentageRecebida) {
    const reject = message => {
        send(player.socket, {
            type: "imitation_rejected",
            message,

            attempts_left: player.attemptsLeft,
            attempts_used: player.attemptsUsed,

            passed: player.passedRound,
            audio_finished: player.audioFinished,

            round: room.round
        });
    };

    if (
        room.status !== "playing" ||
        player.dead ||
        player.won
    ) {
        reject("A partida não está ativa.");
        return;
    }

    if (player.audioFinished) {
        reject("Você já terminou o áudio desta rodada.");
        return;
    }

    if (player.attemptsLeft <= 0) {
        player.audioFinished = true;

        reject("Você não tem mais tentativas.");
        verificarFimDaRodada(room);

        return;
    }

    const percentage = normalizarPorcentagem(
        percentageRecebida
    );

    if (percentage === null) {
        reject("Porcentagem inválida.");
        return;
    }

    const now = Date.now();

    if (
        player.lastImitationAt > 0 &&
        now - player.lastImitationAt < IMITATION_COOLDOWN
    ) {
        reject("Aguarde antes de tentar novamente.");
        return;
    }

    player.lastImitationAt = now;

    player.attemptsUsed++;

    player.attemptsLeft = Math.max(
        0,
        MAX_ATTEMPTS - player.attemptsUsed
    );

    player.imitation = percentage;

    const passou = percentage >= MIN_PERFECTION;

    if (passou) {
        player.passedRound = true;
        player.audioFinished = true;
        player.suspicion = 0;

        if (room.farmer.targetId === player.id) {
            room.farmer.targetId = null;
            room.farmer.mode = "walking";
        }
    } else {
        player.passedRound = false;
        player.suspicion = calcularSuspeita(percentage);

        if (player.attemptsLeft <= 0) {
            player.audioFinished = true;
        }
    }

    console.log(
        `[IMITAÇÃO] ${player.name}: ${percentage}% | passou=${passou} | terminou=${player.audioFinished} | tentativas=${player.attemptsUsed}/${MAX_ATTEMPTS}`
    );

    send(player.socket, {
        type: "imitation_attempt_result",

        id: player.id,
        player_id: player.id,
        player_name: player.name,

        percentage,

        attempts_used: player.attemptsUsed,
        attempts_left: player.attemptsLeft,

        passed: passou,
        eliminated: false,

        audio_finished: player.audioFinished,

        round: room.round
    });

    broadcast(room, {
        type: "imitation_updated",

        id: player.id,
        player_id: player.id,
        player_name: player.name,

        percentage,
        suspicion: player.suspicion,

        passed: passou,
        eliminated: false,

        audio_finished: player.audioFinished,

        round: room.round
    });

    if (passou) {
        broadcast(room, {
            type: "player_passed_round",
            id: player.id,
            player_id: player.id,
            round: room.round,
            percentage
        });
    }

    if (player.audioFinished) {
        broadcast(room, {
            type: "player_audio_finished",

            id: player.id,
            player_id: player.id,
            player_name: player.name,

            passed: player.passedRound,
            attempts_used: player.attemptsUsed,

            round: room.round
        });
    }

    if (!passou) {
        broadcast(room, {
            type: "player_failed_imitation",

            id: player.id,
            player_id: player.id,
            player_name: player.name,

            suspicion: player.suspicion,

            attempts_left: player.attemptsLeft,
            audio_finished: player.audioFinished,

            can_still_win: true,
            round: room.round
        });
    }

    sendRoomState(room);
    broadcastPositions(room);

    verificarFimDaPartida(room);

    if (room.status === "playing") {
        verificarFimDaRodada(room);
    }
}


// ==========================================
// FAZENDEIRO: VISÃO E DIREÇÃO
// ==========================================

function farmerCanSeePlayer(farmer, player) {
    const dx = player.x - farmer.x;
    const dy = player.y - farmer.y;

    const dist = Math.hypot(dx, dy);

    if (
        dist > FARMER_VISION_DISTANCE ||
        dist < 0.01
    ) {
        return false;
    }

    const forwardLength = Math.hypot(
        farmer.directionX,
        farmer.directionY
    );

    if (forwardLength < 0.01) {
        return true;
    }

    const forwardX = farmer.directionX / forwardLength;
    const forwardY = farmer.directionY / forwardLength;

    const toPlayerX = dx / dist;
    const toPlayerY = dy / dist;

    const dot = clamp(
        forwardX * toPlayerX + forwardY * toPlayerY,
        -1,
        1
    );

    const angle = Math.acos(dot) * 180 / Math.PI;

    return angle <= FARMER_VISION_ANGLE / 2;
}

function setFarmerDirection(farmer, dx, dy) {
    const length = Math.hypot(dx, dy);

    if (length < 0.001) return;

    farmer.directionX = dx / length;
    farmer.directionY = dy / length;

    farmer.rotationY = Math.atan2(
        -farmer.directionX,
        -farmer.directionY
    );
}


// ==========================================
// ESCOLHA ESTÁVEL DO ALVO
// ==========================================

function getValidFarmerTarget(room) {
    const farmer = room.farmer;

    if (!farmer.targetId) {
        return null;
    }

    const player = room.players.get(farmer.targetId);

    if (!player) {
        return null;
    }

    if (
        player.dead ||
        player.won ||
        player.passedRound
    ) {
        return null;
    }

    return player;
}

function chooseFarmerTarget(room) {
    const farmer = room.farmer;

    const currentTarget = getValidFarmerTarget(room);

    if (currentTarget) {
        return currentTarget;
    }

    farmer.targetId = null;

    const activePlayers = getActivePlayers(room);

    let suspiciousTarget = null;
    let bestSuspicion = -1;

    for (const player of activePlayers) {
        if (
            player.passedRound ||
            player.suspicion <= 0
        ) {
            continue;
        }

        const score =
            player.suspicion -
            distance(farmer, player) * 0.5;

        if (score > bestSuspicion) {
            bestSuspicion = score;
            suspiciousTarget = player;
        }
    }

    if (suspiciousTarget) {
        return suspiciousTarget;
    }

    let visibleTarget = null;
    let nearestDistance = Infinity;

    for (const player of activePlayers) {
        if (player.passedRound) continue;

        if (!farmerCanSeePlayer(farmer, player)) {
            continue;
        }

        const dist = distance(farmer, player);

        if (dist < nearestDistance) {
            nearestDistance = dist;
            visibleTarget = player;
        }
    }

    return visibleTarget;
}


// ==========================================
// MOVIMENTO DO FAZENDEIRO
// ==========================================

function moveFarmerTowards(farmer, target, speed, delta) {
    const dx = target.x - farmer.x;
    const dy = target.y - farmer.y;

    const dist = Math.hypot(dx, dy);

    if (dist <= 0.01) return;

    setFarmerDirection(farmer, dx, dy);

    const amount = Math.min(speed * delta, dist);

    farmer.x += (dx / dist) * amount;
    farmer.y += (dy / dist) * amount;

    farmer.x = clamp(farmer.x, MAP_MIN, MAP_MAX);
    farmer.y = clamp(farmer.y, MAP_MIN, MAP_MAX);

    farmer.height = FARMER_GROUND_HEIGHT;
}

function updateFarmerPatrol(room, delta) {
    const farmer = room.farmer;

    const point = PATROL_POINTS[farmer.patrolIndex];

    if (!point) {
        farmer.patrolIndex = 0;
        return;
    }

    if (distance(farmer, point) < 1.0) {
        farmer.patrolIndex =
            (farmer.patrolIndex + 1) % PATROL_POINTS.length;

        return;
    }

    moveFarmerTowards(
        farmer,
        point,
        FARMER_WALK_SPEED,
        delta
    );
}

function updateFarmer(room, delta) {
    if (room.status !== "playing") return;

    const farmer = room.farmer;
    const target = chooseFarmerTarget(room);

    farmer.height = FARMER_GROUND_HEIGHT;
    farmer.verticalVelocity = 0;

    if (target) {
        farmer.targetId = target.id;

        const dist = distance(farmer, target);

        farmer.mode = dist <= FARMER_RUN_DISTANCE
            ? "chasing"
            : "walking";

        const speed = farmer.mode === "chasing"
            ? FARMER_RUN_SPEED
            : FARMER_WALK_SPEED;

        moveFarmerTowards(
            farmer,
            target,
            speed,
            delta
        );

        if (
            distance(farmer, target) <=
            FARMER_CATCH_DISTANCE
        ) {
            catchPlayer(room, target);
        }

        return;
    }

    farmer.targetId = null;
    farmer.mode = "walking";

    updateFarmerPatrol(room, delta);
}


// ==========================================
// CAPTURAR JOGADOR
// ==========================================

function catchPlayer(room, player) {
    if (
        room.status !== "playing" ||
        player.dead ||
        player.won
    ) {
        return;
    }

    player.dead = true;
    player.suspicion = 0;

    player.moving = false;
    player.running = false;
    player.jumping = false;

    send(player.socket, {
        type: "game_over",

        id: player.id,
        player_id: player.id,

        reason: "farmer_caught",
        message: "O fazendeiro alcançou você!"
    });

    broadcast(room, {
        type: "player_caught",

        id: player.id,
        player_id: player.id,
        player_name: player.name
    });

    broadcast(room, {
        type: "player_eliminated",

        id: player.id,
        player_id: player.id,
        player_name: player.name,

        reason: "farmer_caught"
    });

    if (room.farmer.targetId === player.id) {
        room.farmer.targetId = null;
        room.farmer.mode = "walking";
    }

    sendRoomState(room);
    broadcastPositions(room);

    verificarFimDaPartida(room);

    if (room.status === "playing") {
        verificarFimDaRodada(room);
    }
}


// ==========================================
// MOVIMENTO DOS JOGADORES
// ==========================================

function updatePlayerPosition(
    room,
    player,
    x,
    y,
    height,
    animationData = {}
) {
    if (
        room.status !== "playing" ||
        player.dead ||
        player.won
    ) {
        return;
    }

    if (
        typeof x !== "number" ||
        typeof y !== "number" ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
    ) {
        return;
    }

    if (
        typeof height !== "number" ||
        !Number.isFinite(height)
    ) {
        height = player.height;
    }

    x = clamp(x, MAP_MIN, MAP_MAX);
    y = clamp(y, MAP_MIN, MAP_MAX);

    height = clamp(
        height,
        MIN_PLAYER_HEIGHT,
        MAX_PLAYER_HEIGHT
    );

    const now = Date.now();

    const elapsed = Math.max(
        0.05,
        (now - player.lastMoveAt) / 1000
    );

    const validatedTime = Math.min(elapsed, 0.5);

    const maxDistance =
        PLAYER_SPEED_LIMIT * validatedTime + 0.5;

    const maxVerticalDistance =
        PLAYER_VERTICAL_SPEED_LIMIT * validatedTime + 0.75;

    if (distance(player, { x, y }) > maxDistance) {
        return;
    }

    if (
        Math.abs(height - player.lastHeight) >
        maxVerticalDistance
    ) {
        return;
    }

    player.lastX = player.x;
    player.lastY = player.y;

    player.x = x;
    player.y = y;

    player.lastHeight = height;
    player.height = height;

    player.moving = Boolean(animationData.moving);
    player.running = Boolean(animationData.running);

    player.jumping =
        height > PLAYER_HEIGHT_SPAWN + 0.15;

    if (
        typeof animationData.rotation_y === "number" &&
        Number.isFinite(animationData.rotation_y)
    ) {
        player.rotationY = animationData.rotation_y;
    }

    player.lastMoveAt = now;

    // Cada jogador pode coletar seu próprio pão.
    if (
        room.bread &&
        !playerAlreadyTookBread(room, player) &&
        !player.dead &&
        !player.won &&
        distance(player, room.bread) <= BREAD_PICKUP_DISTANCE
    ) {
        pickupBread(room, player);
    }
}


// ==========================================
// PEGAR O PÃO INDIVIDUALMENTE
// ==========================================

function pickupBread(room, player) {
    if (
        room.status !== "playing" ||
        player.dead ||
        player.won ||
        !room.bread ||
        playerAlreadyTookBread(room, player)
    ) {
        return;
    }

    if (
        distance(player, room.bread) >
        BREAD_PICKUP_DISTANCE
    ) {
        sendError(
            player.socket,
            "Você está longe demais do pão."
        );

        return;
    }

    // Registra somente o jogador que coletou.
    // O pão não desaparece para os outros jogadores.
    if (!Array.isArray(room.bread.takenBy)) {
        room.bread.takenBy = [];
    }

    room.bread.takenBy.push(player.id);

    player.won = true;
    player.suspicion = 0;

    player.moving = false;
    player.running = false;
    player.jumping = false;

    if (room.farmer.targetId === player.id) {
        room.farmer.targetId = null;
        room.farmer.mode = "walking";
    }

    console.log(
        `[PÃO] ${player.name} pegou o pão na sala ${room.code} e venceu!`
    );

    send(player.socket, {
        type: "win",

        id: player.id,
        player_id: player.id,

        reason: "bread_collected",
        message: "Você conseguiu pegar o pão!"
    });

    // A mensagem informa quem pegou.
    // O cliente deve remover o pão somente se o ID for o dele.
    broadcast(room, {
        type: "bread_taken",

        id: player.id,
        player_id: player.id,
        player_name: player.name,

        hideout: room.bread.hideout,

        takenBy: [...room.bread.takenBy]
    });

    sendRoomState(room);
    broadcastPositions(room);

    verificarFimDaPartida(room);

    if (room.status === "playing") {
        verificarFimDaRodada(room);
    }
}


// ==========================================
// CHAT
// ==========================================

function handleChat(room, player, message) {
    // Chat funciona durante a partida e no lobby.
    if (
        !room ||
        !player ||
        player.dead ||
        player.won ||
        typeof message !== "string"
    ) {
        return;
    }

    message = message.trim().substring(0, MAX_CHAT_LENGTH);

    if (!message) return;

    broadcast(room, {
        type: "chat",

        id: player.id,
        player_id: player.id,

        name: player.name,
        message,

        time: Date.now()
    });
}


// ==========================================
// SAIR DA SALA
// ==========================================

function leaveRoom(socket, disconnected = false) {
    const clientData = clients.get(socket);

    if (!clientData) return;

    const room = rooms.get(clientData.roomCode);

    clients.delete(socket);

    if (!room) return;

    const player = room.players.get(clientData.playerId);

    if (!player) return;

    room.players.delete(player.id);

    broadcast(room, {
        type: "player_left",

        id: player.id,
        player_id: player.id,
        player_name: player.name,

        disconnected
    });

    if (room.hostId === player.id) {
        const next = room.players.values().next().value;

        room.hostId = next ? next.id : null;
    }

    if (room.farmer.targetId === player.id) {
        room.farmer.targetId = null;
        room.farmer.mode = "walking";
    }

    if (room.players.size === 0) {
        rooms.delete(room.code);
        return;
    }

    if (room.status === "playing") {
        verificarFimDaPartida(room);

        if (room.status === "playing") {
            verificarFimDaRodada(room);
        }
    }

    sendRoomState(room);
    broadcastPositions(room);
}


// ==========================================
// MENSAGENS
// ==========================================

function handleMessage(socket, data) {
    let message;

    try {
        message = JSON.parse(data.toString());
    } catch (_) {
        sendError(socket, "Mensagem inválida.");
        return;
    }

    if (
        !message ||
        typeof message.type !== "string"
    ) {
        sendError(socket, "Tipo de mensagem inválido.");
        return;
    }

    const clientData = clients.get(socket);

    switch (message.type) {
        case "create_room":
            if (clientData) {
                sendError(socket, "Você já está em uma sala.");
                return;
            }

            createRoom(
                socket,
                message.name || message.player_name
            );

            break;

        case "join_room":
            if (clientData) {
                sendError(socket, "Você já está em uma sala.");
                return;
            }

            joinRoom(
                socket,
                message.code || message.room_code,
                message.name || message.player_name
            );

            break;

        case "quick_room":
        case "quick_join":
            if (clientData) {
                sendError(socket, "Você já está em uma sala.");
                return;
            }

            quickRoom(
                socket,
                message.name || message.player_name
            );

            break;

        case "start_game":
            requestStartGame(socket, clientData);
            break;

        case "move": {
            if (!clientData) return;

            const room = rooms.get(clientData.roomCode);

            if (!room) return;

            const player = getRoomPlayer(
                room,
                clientData.playerId
            );

            if (!player) return;

            updatePlayerPosition(
                room,
                player,
                message.x,
                message.y,
                message.height,
                {
                    moving: message.moving,
                    running: message.running,
                    rotation_y: message.rotation_y
                }
            );

            break;
        }

        case "imitation_result": {
            if (!clientData) {
                sendError(socket, "Você não está em uma sala.");
                return;
            }

            const room = rooms.get(clientData.roomCode);

            if (!room) return;

            const player = getRoomPlayer(
                room,
                clientData.playerId
            );

            if (!player) return;

            updateImitation(
                room,
                player,
                message.percentage
            );

            break;
        }

        case "pickup_bread": {
            if (!clientData) return;

            const room = rooms.get(clientData.roomCode);

            if (!room) return;

            const player = getRoomPlayer(
                room,
                clientData.playerId
            );

            if (!player) return;

            pickupBread(room, player);

            break;
        }

        case "chat":
        case "send_chat": {
            if (!clientData) return;

            const room = rooms.get(clientData.roomCode);

            if (!room) return;

            const player = getRoomPlayer(
                room,
                clientData.playerId
            );

            if (!player) return;

            handleChat(
                room,
                player,
                message.message
            );

            break;
        }

        case "leave_room":
            leaveRoom(socket);
            break;

        case "ping":
            send(socket, {
                type: "pong",
                time: Date.now()
            });

            break;

        default:
            sendError(
                socket,
                "Ação desconhecida: " + message.type
            );

            break;
    }
}


// ==========================================
// WEBSOCKET
// ==========================================

wss.on("connection", socket => {
    send(socket, {
        type: "connected",
        message: "Conectado ao servidor do jogo!"
    });

    socket.on("message", data => {
        if (data.length > MAX_MESSAGE_LENGTH) {
            sendError(socket, "Mensagem muito grande.");
            return;
        }

        try {
            handleMessage(socket, data);
        } catch (error) {
            console.error(
                "Erro ao processar mensagem:",
                error
            );

            sendError(
                socket,
                "Erro interno ao processar a mensagem."
            );
        }
    });

    socket.on("close", () => {
        leaveRoom(socket, true);
    });

    socket.on("error", error => {
        console.error(
            "Erro WebSocket:",
            error.message
        );

        leaveRoom(socket, true);
    });
});


// ==========================================
// LOOP PRINCIPAL
// ==========================================

setInterval(() => {
    const now = Date.now();

    for (const room of rooms.values()) {
        if (room.status !== "playing") {
            continue;
        }

        const delta = Math.min(
            (now - room.lastTick) / 1000,
            0.2
        );

        room.lastTick = now;

        updateFarmer(room, delta);

        if (
            now - room.lastPositionBroadcastAt >=
            POSITION_BROADCAST_INTERVAL
        ) {
            room.lastPositionBroadcastAt = now;

            broadcastPositions(room);
        }

        if (
            now - room.lastStateBroadcastAt >=
            STATE_BROADCAST_INTERVAL
        ) {
            room.lastStateBroadcastAt = now;

            sendRoomState(room);
        }
    }
}, TICK_RATE);


// ==========================================
// INICIALIZAÇÃO
// ==========================================

server.on("error", error => {
    console.error("Erro HTTP:", error.message);
});

wss.on("error", error => {
    console.error("Erro geral WebSocket:", error.message);
});

server.listen(PORT, "0.0.0.0", () => {
    console.log("==================================");
    console.log(" IMITE OU MORRA - ONLINE");
    console.log("==================================");

    console.log("Porta:", PORT);

    console.log(
        "Jogadores:",
        MIN_PLAYERS,
        "até",
        MAX_PLAYERS
    );

    console.log("Tentativas:", MAX_ATTEMPTS);

    console.log(
        "Perfeição mínima:",
        MIN_PERFECTION + "%"
    );

    console.log("Falhar na imitação elimina: NÃO");
    console.log("Jogador reprovado pode vencer: SIM");
    console.log("Fazendeiro persegue reprovados: SIM");
    console.log("Rodada avança após todos terminarem o áudio: SIM");

    console.log("Animais:", ANIMALS.join(", "));

    console.log("Perseguição estável ativada");
    console.log("Altura do fazendeiro fixa ativada");
    console.log("Patrulha do fazendeiro ativada");
    console.log("Rodadas automáticas ativadas");
    console.log("Vitória individual pelo pão ativada");
    console.log("Coleta automática do pão ativada");
    console.log("Pão permanece para os outros jogadores");

    console.log(
        "Distância para pegar o pão:",
        BREAD_PICKUP_DISTANCE,
        "metros"
    );

    console.log("Reinício da partida na mesma sala ativado");
    console.log("Chat no lobby ativado");
    console.log("WebSocket ativo");
});
