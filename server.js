
"use strict";

const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 10000;

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 5;
const ROOM_CODE_LENGTH = 5;

const TICK_RATE = 100;
const START_COUNTDOWN = 8000;

const MAX_ATTEMPTS = 5;
const MIN_PERFECTION = 50;
const IMITATION_COOLDOWN = 1500;

const PLAYER_SPEED_LIMIT = 350;
const FARMER_SPEED = 115;
const FARMER_CATCH_DISTANCE = 48;
const BREAD_PICKUP_DISTANCE = 65;

const MAP_WIDTH = 2000;
const MAP_HEIGHT = 1200;

const MAX_MESSAGE_LENGTH = 12000;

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

const server = http.createServer((req, res) => {
	if (req.url === "/" || req.url === "/health") {
		res.writeHead(200, {
			"Content-Type": "application/json"
		});

		res.end(JSON.stringify({
			status: "online",
			game: "Imitar Animais",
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


function createId() {
	return crypto.randomUUID();
}


function createRoomCode() {
	const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

	let code = "";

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
		x: 120 + Math.random() * (MAP_WIDTH - 240),
		y: 120 + Math.random() * (MAP_HEIGHT - 240)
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


function send(socket, data) {
	if (!socket || socket.readyState !== WebSocket.OPEN) {
		return;
	}

	socket.send(JSON.stringify(data));
}


function sendError(socket, message) {
	send(socket, {
		type: "error",
		message: message
	});
}


function broadcast(room, data) {
	const message = JSON.stringify(data);

	for (const player of room.players.values()) {
		if (player.socket.readyState === WebSocket.OPEN) {
			player.socket.send(message);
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


function getRoomState(room) {
	return {
		code: room.code,
		status: room.status,

		players: Array.from(room.players.values()).map(player => ({
			id: player.id,
			name: player.name,
			x: player.x,
			y: player.y,
			dead: player.dead,
			won: player.won,
			imitation: player.imitation,

			attempts_left: player.attemptsLeft,
			attempts_used: player.attemptsUsed,
			passed_round: player.passedRound
		})),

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
	broadcast(room, {
		type: "room_state",
		state: getRoomState(room)
	});
}


function createRoom(socket, playerName) {
	const code = createRoomCode();

	const room = {
		code: code,
		status: "waiting",
		players: new Map(),

		hostId: null,

		startAt: 0,
		lastTick: Date.now(),

		currentAnimal: "",
		round: 0,

		farmer: {
			x: MAP_WIDTH / 2,
			y: MAP_HEIGHT / 2,
			targetId: null,
			investigating: false
		},

		bread: {
			x: MAP_WIDTH / 2 + 100,
			y: MAP_HEIGHT / 2 - 80,
			taken: false
		}
	};

	rooms.set(code, room);

	const player = addPlayer(room, socket, playerName);

	if (!player) {
		rooms.delete(code);
		return;
	}

	send(socket, {
		type: "room_created",
		code: code,
		player_id: player.id,
		host: true
	});

	sendRoomState(room);
}


function addPlayer(room, socket, playerName) {
	if (room.players.size >= MAX_PLAYERS) {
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
		id: id,
		name: sanitizeName(playerName),
		socket: socket,

		x: pos.x,
		y: pos.y,

		lastX: pos.x,
		lastY: pos.y,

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

	broadcast(room, {
		type: "player_joined",
		player: {
			id: player.id,
			name: player.name,
			x: player.x,
			y: player.y
		}
	});

	if (room.players.size >= MIN_PLAYERS && room.startAt === 0) {
		room.startAt = Date.now() + START_COUNTDOWN;

		broadcast(room, {
			type: "countdown",
			duration: START_COUNTDOWN
		});
	}

	return player;
}


function sanitizeName(name) {
	if (typeof name !== "string") {
		return "Jogador";
	}

	name = name.trim();

	if (name.length === 0) {
		return "Jogador";
	}

	return name.substring(0, 20);
}


function joinRoom(socket, code, playerName) {
	if (typeof code !== "string") {
		sendError(socket, "Código inválido.");
		return;
	}

	code = code.trim().toUpperCase();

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

		if (!player) {
			return;
		}

		send(socket, {
			type: "quick_room_joined",
			code: selectedRoom.code,
			player_id: player.id,
			host: player.id === selectedRoom.hostId
		});

		sendRoomState(selectedRoom);
		return;
	}

	createRoom(socket, playerName);
}


// ==========================================
// SISTEMA DE RODADAS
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
	if (room.status !== "waiting") {
		return;
	}

	if (room.players.size < MIN_PLAYERS) {
		room.startAt = 0;
		return;
	}

	room.status = "playing";
	room.round = 0;

	room.farmer.x = MAP_WIDTH / 2;
	room.farmer.y = MAP_HEIGHT / 2;
	room.farmer.targetId = null;
	room.farmer.investigating = false;

	room.bread.taken = false;

	for (const player of room.players.values()) {
		player.dead = false;
		player.won = false;

		player.imitation = 0;
		player.suspicion = 0;

		player.attemptsLeft = MAX_ATTEMPTS;
		player.attemptsUsed = 0;
		player.passedRound = false;

		const pos = randomPosition();

		player.x = pos.x;
		player.y = pos.y;

		player.lastX = pos.x;
		player.lastY = pos.y;
		player.lastMoveAt = Date.now();
	}

	iniciarNovaRodada(room, true);
}


function iniciarNovaRodada(room, primeiraRodada = false) {
	if (room.status !== "playing") {
		return;
	}

	if (getActivePlayers(room).length === 0) {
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
			state: getRoomState(room)
		});
	}

	broadcast(room, {
		type: "animal_sound",
		animal: room.currentAnimal,
		round: room.round
	});

	sendRoomState(room);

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

	const todosPassaram = ativos.every(
		player => player.passedRound
	);

	if (!todosPassaram) {
		return;
	}

	iniciarNovaRodada(room);
}


// ==========================================
// SISTEMA DE IMITAÇÃO E 5 TENTATIVAS
// ==========================================

function calcularSuspeita(percentage) {
	if (percentage <= 20) {
		return 100;
	}

	if (percentage <= 49) {
		return 75;
	}

	if (percentage <= 89) {
		return 25;
	}

	if (percentage < 100) {
		return 15;
	}

	return 55;
}


function updateImitation(room, player, percentage) {
	if (room.status !== "playing") {
		return;
	}

	if (player.dead || player.won) {
		return;
	}

	if (player.passedRound) {
		sendError(
			player.socket,
			"Você já passou nesta rodada. Aguarde os outros jogadores."
		);
		return;
	}

	if (typeof percentage !== "number" || !Number.isFinite(percentage)) {
		sendError(player.socket, "Porcentagem inválida.");
		return;
	}

	const now = Date.now();

	if (now - player.lastImitationAt < IMITATION_COOLDOWN) {
		sendError(
			player.socket,
			"Aguarde um pouco antes de enviar outra tentativa."
		);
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

	// Resultado individual e sincronizado.
	broadcast(room, {
		type: "imitation_attempt_result",

		player_id: player.id,
		player_name: player.name,

		percentage: percentage,

		attempts_used: player.attemptsUsed,
		attempts_left: player.attemptsLeft,

		passed: passou,
		eliminated: eliminado,

		round: room.round
	});

	// Mantém compatibilidade com o evento anterior.
	broadcast(room, {
		type: "imitation_updated",
		player_id: player.id,
		percentage: percentage,
		suspicion: player.suspicion
	});

	if (passou) {
		send(player.socket, {
			type: "player_passed_round",
			round: room.round,
			percentage: percentage,
			message: "Você conseguiu imitar o animal!"
		});
	}

	if (eliminado) {
		send(player.socket, {
			type: "game_over",
			reason: "imitation_failed",
			message: "Você gastou suas 5 tentativas e não conseguiu imitar o animal."
		});

		broadcast(room, {
			type: "player_eliminated",
			player_id: player.id,
			player_name: player.name,
			reason: "imitation_failed"
		});

		console.log(
			player.name,
			"foi eliminado na rodada",
			room.round
		);
	}

	sendRoomState(room);

	if (getActivePlayers(room).length === 0) {
		broadcast(room, {
			type: "all_players_caught"
		});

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

		let score = suspicion;

		score += Math.max(0, 100 - dist / 10);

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

	farmer.x = clamp(farmer.x, 0, MAP_WIDTH);
	farmer.y = clamp(farmer.y, 0, MAP_HEIGHT);

	if (distance(farmer, target) <= FARMER_CATCH_DISTANCE) {
		catchPlayer(room, target);
	}
}


function catchPlayer(room, player) {
	if (player.dead || player.won) {
		return;
	}

	player.dead = true;
	player.suspicion = 0;

	send(player.socket, {
		type: "game_over",
		reason: "farmer_caught",
		message: "O fazendeiro descobriu você!"
	});

	broadcast(room, {
		type: "player_caught",
		player_id: player.id,
		player_name: player.name
	});

	if (room.farmer.targetId === player.id) {
		room.farmer.targetId = null;
		room.farmer.investigating = false;
	}

	if (getActivePlayers(room).length === 0) {
		broadcast(room, {
			type: "all_players_caught"
		});
	} else {
		verificarFimDaRodada(room);
	}

	sendRoomState(room);
}


// ==========================================
// MOVIMENTAÇÃO DOS JOGADORES
// ==========================================

function updatePlayerPosition(room, player, x, y) {
	if (room.status !== "playing") {
		return;
	}

	if (player.dead || player.won) {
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

	x = clamp(x, 0, MAP_WIDTH);
	y = clamp(y, 0, MAP_HEIGHT);

	const now = Date.now();

	const elapsed = Math.max(
		0.05,
		(now - (player.lastMoveAt || now - 100)) / 1000
	);

	const maxDistance =
		PLAYER_SPEED_LIMIT * Math.min(elapsed, 0.5) + 25;

	const newDistance = distance(
		{ x: player.x, y: player.y },
		{ x: x, y: y }
	);

	if (newDistance > maxDistance) {
		return;
	}

	player.lastX = player.x;
	player.lastY = player.y;

	player.x = x;
	player.y = y;

	player.lastMoveAt = now;

	broadcast(room, {
		type: "player_moved",
		player_id: player.id,
		x: player.x,
		y: player.y
	});
}


// ==========================================
// SISTEMA DO PÃO E VITÓRIA
// ==========================================

function pickupBread(room, player) {
	if (room.status !== "playing") {
		return;
	}

	if (player.dead || player.won) {
		return;
	}

	if (room.bread.taken) {
		return;
	}

	const dist = distance(player, room.bread);

	if (dist > BREAD_PICKUP_DISTANCE) {
		sendError(player.socket, "Você está longe demais do pão.");
		return;
	}

	room.bread.taken = true;
	player.won = true;

	send(player.socket, {
		type: "win",
		reason: "bread_collected",
		message: "Você conseguiu pegar o pão!"
	});

	broadcast(room, {
		type: "bread_taken",
		player_id: player.id,
		player_name: player.name
	});

	verificarFimDaRodada(room);

	sendRoomState(room);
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
		player_id: player.id,
		player_name: player.name,
		disconnected: disconnected
	});

	if (room.hostId === player.id) {
		const nextPlayer = room.players.values().next().value;
		room.hostId = nextPlayer ? nextPlayer.id : null;
	}

	if (room.players.size === 0) {
		rooms.delete(room.code);
		return;
	}

	if (room.status === "waiting" && room.players.size < MIN_PLAYERS) {
		room.startAt = 0;

		broadcast(room, {
			type: "countdown_cancelled"
		});
	}

	if (room.farmer.targetId === player.id) {
		room.farmer.targetId = null;
		room.farmer.investigating = false;
	}

	if (room.status === "playing") {
		verificarFimDaRodada(room);
	}

	sendRoomState(room);
}


// ==========================================
// MENSAGENS DO CLIENTE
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

			createRoom(socket, message.name);
			break;
		}

		case "join_room": {
			if (clientData) {
				sendError(socket, "Você já está em uma sala.");
				return;
			}

			joinRoom(socket, message.code, message.name);
			break;
		}

		case "quick_room": {
			if (clientData) {
				sendError(socket, "Você já está em uma sala.");
				return;
			}

			quickRoom(socket, message.name);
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
				message.y
			);

			break;
		}

		case "imitation_result": {
			if (!clientData) return;

			const room = rooms.get(clientData.roomCode);
			if (!room) return;

			const player = getRoomPlayer(room, clientData.playerId);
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

			const player = getRoomPlayer(room, clientData.playerId);
			if (!player) return;

			pickupBread(room, player);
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
			sendError(
				socket,
				"Ação desconhecida: " + message.type
			);

			break;
		}
	}
}


// ==========================================
// CONEXÕES WEBSOCKET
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

	socket.on("error", () => {
		leaveRoom(socket, true);
	});
});


// ==========================================
// LOOP PRINCIPAL
// ==========================================

setInterval(() => {
	const now = Date.now();

	for (const room of rooms.values()) {
		if (room.status === "waiting") {
			if (room.startAt > 0 && now >= room.startAt) {
				startGame(room);
			}

			continue;
		}

		if (room.status !== "playing") {
			continue;
		}

		const delta = Math.min(
			(now - room.lastTick) / 1000,
			0.2
		);

		room.lastTick = now;

		updateFarmer(room, delta);

		if (now % 500 < TICK_RATE) {
			sendRoomState(room);
		}
	}
}, TICK_RATE);


server.listen(PORT, "0.0.0.0", () => {
	console.log("==================================");
	console.log(" SERVIDOR IMITAR ANIMAIS ONLINE");
	console.log("==================================");
	console.log("Porta:", PORT);
	console.log("Jogadores por sala:", MIN_PLAYERS, "até", MAX_PLAYERS);
	console.log("Tentativas por rodada:", MAX_ATTEMPTS);
	console.log("Perfeição mínima:", MIN_PERFECTION + "%");
	console.log("WebSocket ativo");
});
