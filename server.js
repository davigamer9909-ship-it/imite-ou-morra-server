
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

const FARMER_SPEED = 3.5;
const FARMER_CATCH_DISTANCE = 1.6;
const BREAD_PICKUP_DISTANCE = 2.0;

const MAP_MIN = -55;
const MAP_MAX = 55;

const PLAYER_SPAWN = {
	x: 0.0,
	y: 2.06
};

const PLAYER_HEIGHT_SPAWN = 2.374;

const FARMER_SPAWN = {
	x: 4.519,
	y: -20.0
};

const BREAD_SPAWN = {
	x: 10.0,
	y: -15.0
};

const MIN_PLAYER_HEIGHT = -10.0;
const MAX_PLAYER_HEIGHT = 30.0;

const MAX_MESSAGE_LENGTH = 12000;
const MAX_CHAT_LENGTH = 240;

const POSITION_BROADCAST_INTERVAL = 100;
const STATE_BROADCAST_INTERVAL = 500;

const ANIMALS = [
	"vaca",
	"galinha",
	"cachorro",
	"gato",
	"porco",
	"ovelha",
	"cavalo",
	"pato",
	"galo",
	"cabrito"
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
			max_players: MAX_PLAYERS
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
// FUNÇÕES BÁSICAS
// ==========================================

function createId() {
	return crypto.randomUUID();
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

function randomPosition() {
	return {
		x: PLAYER_SPAWN.x,
		y: PLAYER_SPAWN.y
	};
}

function distance(a, b) {
	const dx = a.x - b.x;
	const dy = a.y - b.y;

	return Math.sqrt(dx * dx + dy * dy);
}

function clamp(value, min, max) {
	return Math.max(min, Math.min(max, value));
}

function sanitizeName(name) {
	if (typeof name !== "string") {
		return "Jogador";
	}

	name = name.trim();

	if (!name) {
		return "Jogador";
	}

	return name.substring(0, 20);
}

function send(socket, data) {
	if (!socket || socket.readyState !== WebSocket.OPEN) {
		return;
	}

	try {
		socket.send(JSON.stringify(data));
	} catch (error) {
		console.error("Erro ao enviar:", error.message);
	}
}

function sendError(socket, message) {
	send(socket, {
		type: "error",
		message
	});
}

function broadcast(room, data) {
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

function getRoomPlayer(room, playerId) {
	return room.players.get(playerId) || null;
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
		height: player.height,

		dead: player.dead,
		won: player.won,

		imitation: player.imitation,
		suspicion: player.suspicion,

		attempts_left: player.attemptsLeft,
		attempts_used: player.attemptsUsed,

		passed_round: player.passedRound
	};
}


// ==========================================
// ESTADO DA SALA
// ==========================================

function getRoomState(room) {
	return {
		code: room.code,
		status: room.status,
		host_id: room.hostId,

		players: Array.from(room.players.values()).map(
			getPublicPlayer
		),

		farmer: {
			x: room.farmer.x,
			y: room.farmer.y,
			target_id: room.farmer.targetId,
			investigating: room.farmer.investigating
		},

		bread: {
			x: room.bread.x,
			y: room.bread.y,
			taken: room.bread.taken
		},

		current_animal: room.currentAnimal,
		round: room.round,

		active_players: getActivePlayers(room).length
	};
}

function sendRoomState(room) {
	const state = getRoomState(room);

	broadcast(room, {
		type: "room_state",
		...state,
		state
	});
}


// ==========================================
// SINCRONIZAÇÃO
// ==========================================

function broadcastPositions(room) {
	if (room.status !== "playing") {
		return;
	}

	const players = Array.from(room.players.values()).map(
		getPublicPlayer
	);

	broadcast(room, {
		type: "positions_updated",
		players
	});

	broadcast(room, {
		type: "farmer_position",
		x: room.farmer.x,
		y: room.farmer.y,
		target_id: room.farmer.targetId,
		investigating: room.farmer.investigating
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

		startAt: 0,
		lastTick: Date.now(),

		lastPositionBroadcastAt: 0,
		lastStateBroadcastAt: 0,

		currentAnimal: "",
		round: 0,

		farmer: {
			x: FARMER_SPAWN.x,
			y: FARMER_SPAWN.y,
			targetId: null,
			investigating: false
		},

		bread: {
			x: BREAD_SPAWN.x,
			y: BREAD_SPAWN.y,
			taken: false
		}
	};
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

function addPlayer(room, socket, playerName) {
	if (room.players.size >= MAX_PLAYERS) {
		send(socket, {
			type: "room_full"
		});

		sendError(socket, "Esta sala está cheia.");
		return null;
	}

	if (room.status !== "waiting") {
		sendError(socket, "A partida desta sala já começou.");
		return null;
	}

	const id = createId();
	const pos = randomPosition();

	const player = {
		id,
		name: sanitizeName(playerName),
		socket,

		x: pos.x,
		y: pos.y,
		height: PLAYER_HEIGHT_SPAWN,

		lastX: pos.x,
		lastY: pos.y,
		lastHeight: PLAYER_HEIGHT_SPAWN,

		imitation: 0,
		suspicion: 0,

		attemptsLeft: MAX_ATTEMPTS,
		attemptsUsed: 0,

		passedRound: false,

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

function joinRoom(socket, code, playerName) {
	if (typeof code !== "string") {
		sendError(socket, "Código inválido.");
		return;
	}

	code = code.trim().toUpperCase();

	if (code.length !== ROOM_CODE_LENGTH) {
		sendError(socket, "O código da sala deve ter 5 caracteres.");
		return;
	}

	const room = rooms.get(code);

	if (!room) {
		sendError(socket, "Sala não encontrada.");
		return;
	}

	const player = addPlayer(room, socket, playerName);

	if (!player) {
		return;
	}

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
		const player = addPlayer(
			selectedRoom,
			socket,
			playerName
		);

		if (!player) {
			return;
		}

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
// INÍCIO MANUAL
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
		sendError(socket, "A partida já foi iniciada.");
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

	if (room.players.size > MAX_PLAYERS) {
		sendError(socket, "Quantidade máxima de jogadores excedida.");
		return;
	}

	if (!startGame(room)) {
		sendError(socket, "Não foi possível iniciar a partida.");
	}
}


// ==========================================
// RODADAS
// ==========================================

function resetRoundPlayers(room) {
	for (const player of room.players.values()) {
		if (player.dead || player.won) {
			continue;
		}

		player.imitation = 0;
		player.suspicion = 0;

		player.attemptsLeft = MAX_ATTEMPTS;
		player.attemptsUsed = 0;

		player.passedRound = false;
		player.lastImitationAt = 0;
	}
}

function sortearAnimal() {
	return ANIMALS[
		Math.floor(Math.random() * ANIMALS.length)
	];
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
	room.startAt = 0;
	room.round = 0;

	room.farmer.x = FARMER_SPAWN.x;
	room.farmer.y = FARMER_SPAWN.y;
	room.farmer.targetId = null;
	room.farmer.investigating = false;

	room.bread.x = BREAD_SPAWN.x;
	room.bread.y = BREAD_SPAWN.y;
	room.bread.taken = false;

	for (const player of room.players.values()) {
		player.dead = false;
		player.won = false;

		player.imitation = 0;
		player.suspicion = 0;

		player.attemptsLeft = MAX_ATTEMPTS;
		player.attemptsUsed = 0;
		player.passedRound = false;

		player.x = PLAYER_SPAWN.x;
		player.y = PLAYER_SPAWN.y;
		player.height = PLAYER_HEIGHT_SPAWN;

		player.lastX = player.x;
		player.lastY = player.y;
		player.lastHeight = player.height;

		player.lastMoveAt = Date.now();
	}

	room.lastTick = Date.now();
	room.lastPositionBroadcastAt = 0;
	room.lastStateBroadcastAt = 0;

	iniciarNovaRodada(room, true);

	console.log("Partida iniciada:", room.code);

	return true;
}

function iniciarNovaRodada(room, primeiraRodada = false) {
	if (
		room.status !== "playing" ||
		getActivePlayers(room).length === 0
	) {
		return;
	}

	room.round++;
	resetRoundPlayers(room);
	room.currentAnimal = sortearAnimal();

	if (!primeiraRodada) {
		broadcast(room, {
			type: "round_advanced",
			round: room.round,
			animal: room.currentAnimal,
			message: "Todos passaram! Uma nova rodada começou!"
		});
	}

	if (primeiraRodada) {
		broadcast(room, {
			type: "game_started",
			round: room.round,
			animal: room.currentAnimal,
			state: getRoomState(room)
		});
	}

	broadcast(room, {
		type: "animal_sound",
		animal: room.currentAnimal,
		round: room.round
	});

	sendRoomState(room);
	broadcastPositions(room);

	console.log(
		"Sala",
		room.code,
		"- Rodada",
		room.round,
		"- Animal:",
		room.currentAnimal
	);
}

function verificarFimDaRodada(room) {
	if (room.status !== "playing") {
		return;
	}

	const ativos = getActivePlayers(room);

	if (ativos.length === 0) {
		return;
	}

	if (ativos.every(player => player.passedRound)) {
		iniciarNovaRodada(room);
	}
}


// ==========================================
// FIM DA PARTIDA
// ==========================================

function verificarFimDaPartida(room) {
	if (room.status !== "playing") {
		return;
	}

	if (getActivePlayers(room).length > 0) {
		return;
	}

	const vencedores = Array.from(room.players.values()).filter(
		player => player.won
	);

	room.status = "finished";

	if (vencedores.length > 0) {
		broadcast(room, {
			type: "all_players_finished",
			message: "Todos os jogadores terminaram a partida."
		});
	} else {
		broadcast(room, {
			type: "all_players_caught",
			message: "Todos os jogadores foram eliminados."
		});
	}

	sendRoomState(room);
}


// ==========================================
// IMITAÇÃO
// ==========================================

function calcularSuspeita(percentage) {
	if (percentage <= 20) return 100;
	if (percentage <= 49) return 75;
	if (percentage <= 89) return 25;
	if (percentage < 100) return 15;
	return 55;
}

function updateImitation(room, player, percentage) {
	if (
		room.status !== "playing" ||
		player.dead ||
		player.won
	) {
		return;
	}

	if (player.passedRound) {
		sendError(player.socket, "Você já passou nesta rodada.");
		return;
	}

	if (
		typeof percentage !== "number" ||
		!Number.isFinite(percentage)
	) {
		sendError(player.socket, "Porcentagem inválida.");
		return;
	}

	const now = Date.now();

	if (now - player.lastImitationAt < IMITATION_COOLDOWN) {
		sendError(player.socket, "Aguarde antes de tentar novamente.");
		return;
	}

	percentage = clamp(Math.round(percentage), 0, 100);

	player.lastImitationAt = now;
	player.attemptsUsed++;

	player.attemptsLeft = Math.max(
		0,
		MAX_ATTEMPTS - player.attemptsUsed
	);

	player.imitation = percentage;
	player.suspicion = calcularSuspeita(percentage);

	const passou = percentage >= MIN_PERFECTION;

	if (passou) {
		player.passedRound = true;
	}

	const eliminado = !passou && player.attemptsLeft <= 0;

	if (eliminado) {
		player.dead = true;
		player.suspicion = 0;
	}

	broadcast(room, {
		type: "imitation_attempt_result",
		id: player.id,
		player_id: player.id,
		player_name: player.name,
		percentage,
		attempts_used: player.attemptsUsed,
		attempts_left: player.attemptsLeft,
		passed: passou,
		eliminated,
		round: room.round
	});

	broadcast(room, {
		type: "imitation_updated",
		id: player.id,
		player_id: player.id,
		percentage,
		suspicion: player.suspicion
	});

	if (passou) {
		send(player.socket, {
			type: "player_passed_round",
			id: player.id,
			player_id: player.id,
			round: room.round,
			percentage,
			message: "Você conseguiu imitar o animal!"
		});
	}

	if (eliminado) {
		send(player.socket, {
			type: "game_over",
			reason: "imitation_failed",
			message: "Você gastou suas 5 tentativas."
		});

		broadcast(room, {
			type: "player_eliminated",
			id: player.id,
			player_id: player.id,
			player_name: player.name,
			reason: "imitation_failed"
		});
	}

	sendRoomState(room);
	broadcastPositions(room);

	if (eliminado) {
		verificarFimDaPartida(room);
		return;
	}

	verificarFimDaRodada(room);
}


// ==========================================
// FAZENDEIRO
// ==========================================

function chooseFarmerTarget(room) {
	const activePlayers = getActivePlayers(room);

	if (activePlayers.length === 0) {
		room.farmer.targetId = null;
		room.farmer.investigating = false;
		return;
	}

	let bestPlayer = null;
	let bestScore = -1;

	for (const player of activePlayers) {
		const suspicion = player.suspicion || 0;

		if (suspicion <= 0) {
			continue;
		}

		const dist = distance(room.farmer, player);

		const score = suspicion + Math.max(0, 100 - dist * 2);

		if (score > bestScore) {
			bestScore = score;
			bestPlayer = player;
		}
	}

	if (bestPlayer) {
		room.farmer.targetId = bestPlayer.id;
		room.farmer.investigating = true;
	} else {
		room.farmer.targetId = null;
		room.farmer.investigating = false;
	}
}

function updateFarmer(room, delta) {
	if (room.status !== "playing") {
		return;
	}

	chooseFarmerTarget(room);

	const farmer = room.farmer;

	if (!farmer.targetId) {
		return;
	}

	const target = getRoomPlayer(room, farmer.targetId);

	if (!target || target.dead || target.won) {
		farmer.targetId = null;
		farmer.investigating = false;
		return;
	}

	const dx = target.x - farmer.x;
	const dy = target.y - farmer.y;
	const dist = Math.sqrt(dx * dx + dy * dy);

	if (dist > 0) {
		const move = FARMER_SPEED * delta;

		farmer.x += (dx / dist) * Math.min(move, dist);
		farmer.y += (dy / dist) * Math.min(move, dist);
	}

	farmer.x = clamp(farmer.x, MAP_MIN, MAP_MAX);
	farmer.y = clamp(farmer.y, MAP_MIN, MAP_MAX);

	if (distance(farmer, target) <= FARMER_CATCH_DISTANCE) {
		catchPlayer(room, target);
	}
}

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

	// Derrota individual: não encerra a partida dos outros.
	send(player.socket, {
		type: "lost",
		reason: "farmer_caught",
		message: "O fazendeiro descobriu você!"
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
		room.farmer.investigating = false;
	}

	sendRoomState(room);
	broadcastPositions(room);

	verificarFimDaPartida(room);

	if (room.status === "playing" && getActivePlayers(room).length > 0) {
		verificarFimDaRodada(room);
	}

	console.log(player.name, "foi capturado na sala", room.code);
}


// ==========================================
// MOVIMENTO DOS JOGADORES
// ==========================================

function updatePlayerPosition(room, player, x, y, height) {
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

	// Compatibilidade: se height não vier, mantém a última altura.
	if (typeof height !== "number" || !Number.isFinite(height)) {
		height = player.height;
	}

	x = clamp(x, MAP_MIN, MAP_MAX);
	y = clamp(y, MAP_MIN, MAP_MAX);
	height = clamp(height, MIN_PLAYER_HEIGHT, MAX_PLAYER_HEIGHT);

	const now = Date.now();

	const elapsed = Math.max(
		0.05,
		(now - player.lastMoveAt) / 1000
	);

	const tempoValidado = Math.min(elapsed, 0.5);

	const maxDistance =
		PLAYER_SPEED_LIMIT * tempoValidado + 0.5;

	const maxVerticalDistance =
		PLAYER_VERTICAL_SPEED_LIMIT * tempoValidado + 0.75;

	const newDistance = distance(player, { x, y });

	const diferencaVertical = Math.abs(
		height - player.lastHeight
	);

	if (diferencaVertical <= maxVerticalDistance) {
		player.lastHeight = height;
		player.height = height;
	}

	if (newDistance > maxDistance) {
		return;
	}

	player.lastX = player.x;
	player.lastY = player.y;

	player.x = x;
	player.y = y;

	player.lastMoveAt = now;
}


// ==========================================
// PÃO
// ==========================================

function pickupBread(room, player) {
	if (
		room.status !== "playing" ||
		player.dead ||
		player.won ||
		room.bread.taken
	) {
		return;
	}

	if (distance(player, room.bread) > BREAD_PICKUP_DISTANCE) {
		sendError(player.socket, "Você está longe demais do pão.");
		return;
	}

	room.bread.taken = true;
	player.won = true;

	send(player.socket, {
		type: "win",
		id: player.id,
		player_id: player.id,
		reason: "bread_collected",
		message: "Você conseguiu pegar o pão!"
	});

	broadcast(room, {
		type: "bread_taken",
		id: player.id,
		player_id: player.id,
		player_name: player.name
	});

	sendRoomState(room);
	broadcastPositions(room);

	verificarFimDaPartida(room);

	if (room.status === "playing" && getActivePlayers(room).length > 0) {
		verificarFimDaRodada(room);
	}
}


// ==========================================
// CHAT
// ==========================================

function handleChat(room, player, message) {
	if (
		room.status !== "playing" ||
		player.dead ||
		player.won ||
		typeof message !== "string"
	) {
		return;
	}

	message = message.trim().substring(0, MAX_CHAT_LENGTH);

	if (!message) {
		return;
	}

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

	if (!clientData) {
		return;
	}

	const room = rooms.get(clientData.roomCode);

	clients.delete(socket);

	if (!room) {
		return;
	}

	const player = room.players.get(clientData.playerId);

	if (!player) {
		return;
	}

	room.players.delete(player.id);

	broadcast(room, {
		type: "player_left",
		id: player.id,
		player_id: player.id,
		player_name: player.name,
		disconnected
	});

	if (room.hostId === player.id) {
		const nextPlayer = room.players.values().next().value;
		room.hostId = nextPlayer ? nextPlayer.id : null;
	}

	if (room.players.size === 0) {
		rooms.delete(room.code);
		return;
	}

	if (room.farmer.targetId === player.id) {
		room.farmer.targetId = null;
		room.farmer.investigating = false;
	}

	if (room.status === "playing") {
		verificarFimDaPartida(room);

		if (room.status === "playing" && getActivePlayers(room).length > 0) {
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
	} catch (error) {
		sendError(socket, "Mensagem inválida.");
		return;
	}

	if (!message || typeof message.type !== "string") {
		sendError(socket, "Tipo de mensagem inválido.");
		return;
	}

	const clientData = clients.get(socket);

	switch (message.type) {
		case "create_room": {
			if (clientData) {
				sendError(socket, "Você já está em uma sala.");
				return;
			}

			createRoom(socket, message.name || message.player_name);
			break;
		}

		case "join_room": {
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
		}

		case "quick_room":
		case "quick_join": {
			if (clientData) {
				sendError(socket, "Você já está em uma sala.");
				return;
			}

			quickRoom(socket, message.name || message.player_name);
			break;
		}

		case "start_game": {
			requestStartGame(socket, clientData);
			break;
		}

		case "move": {
			if (!clientData) return;

			const room = rooms.get(clientData.roomCode);
			if (!room) return;

			const player = getRoomPlayer(room, clientData.playerId);
			if (!player) return;

			updatePlayerPosition(
				room,
				player,
				message.x,
				message.y,
				message.height
			);

			break;
		}

		case "imitation_result": {
			if (!clientData) return;

			const room = rooms.get(clientData.roomCode);
			if (!room) return;

			const player = getRoomPlayer(room, clientData.playerId);
			if (!player) return;

			updateImitation(room, player, message.percentage);
			break;
		}

		case "pickup_bread": {
			if (!clientData) return;

			const room = rooms.get(clientData.roomCode);
			if (!room) return;

			const player = getRoomPlayer(room, clientData.playerId);
			if (!player) return;

			pickupBread(room, player);
			break;
		}

		case "chat":
		case "send_chat": {
			if (!clientData) return;

			const room = rooms.get(clientData.roomCode);
			if (!room) return;

			const player = getRoomPlayer(room, clientData.playerId);
			if (!player) return;

			handleChat(room, player, message.message);
			break;
		}

		case "leave_room": {
			leaveRoom(socket);
			break;
		}

		case "ping": {
			send(socket, {
				type: "pong",
				time: Date.now()
			});
			break;
		}

		default: {
			sendError(socket, "Ação desconhecida: " + message.type);
			break;
		}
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

		handleMessage(socket, data);
	});

	socket.on("close", () => {
		leaveRoom(socket, true);
	});

	socket.on("error", error => {
		console.error("Erro WebSocket:", error.message);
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

server.listen(PORT, "0.0.0.0", () => {
	console.log("==================================");
	console.log(" IMITE OU MORRA - ONLINE");
	console.log("==================================");

	console.log("Porta:", PORT);
	console.log("Jogadores:", MIN_PLAYERS, "até", MAX_PLAYERS);
	console.log("Tentativas:", MAX_ATTEMPTS);
	console.log("Perfeição mínima:", MIN_PERFECTION + "%");
	console.log("Início automático: DESATIVADO");
	console.log("Início manual: botão JOGAR");
	console.log("Mapa: coordenadas 3D convertidas em X/Z");
	console.log("Altura dos jogadores: sincronizada");
	console.log("Validação vertical:", PLAYER_VERTICAL_SPEED_LIMIT);
	console.log("Sincronização:", POSITION_BROADCAST_INTERVAL + "ms");
	console.log("WebSocket ativo");
});
