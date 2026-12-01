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
const ANIMAL_SOUND_INTERVAL = 20000;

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
			imitation: player.imitation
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
		nextAnimalAt: 0,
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
		dead: false,
		won: false,

		lastImitationAt: 0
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

function startGame(room) {
	if (room.status !== "waiting") {
		return;
	}

	if (room.players.size < MIN_PLAYERS) {
		room.startAt = 0;
		return;
	}

	room.status = "playing";
	room.round = 1;

	room.farmer.x = MAP_WIDTH / 2;
	room.farmer.y = MAP_HEIGHT / 2;
	room.farmer.targetId = null;
	room.farmer.investigating = false;

	room.bread.taken = false;

	for (const player of room.players.values()) {
		player.dead = false;
		player.won = false;
		player.imitation = 0;

		const pos = randomPosition();

		player.x = pos.x;
		player.y = pos.y;
		player.lastX = pos.x;
		player.lastY = pos.y;
	}

	playNewAnimal(room);

	room.nextAnimalAt = Date.now() + ANIMAL_SOUND_INTERVAL;

	broadcast(room, {
		type: "game_started",
		state: getRoomState(room)
	});

	sendRoomState(room);
}

function playNewAnimal(room) {
	room.currentAnimal =
		ANIMALS[Math.floor(Math.random() * ANIMALS.length)];

	room.round++;

	broadcast(room, {
		type: "animal_sound",
		animal: room.currentAnimal,
		round: room.round
	});
}

function updateImitation(room, player, percentage) {
	if (room.status !== "playing") {
		return;
	}

	if (player.dead || player.won) {
		return;
	}

	if (typeof percentage !== "number" || !Number.isFinite(percentage)) {
		return;
	}

	percentage = clamp(Math.round(percentage), 0, 100);

	player.imitation = percentage;
	player.lastImitationAt = Date.now();

	let suspicion = 0;

	if (percentage <= 20) {
		suspicion = 100;
	} else if (percentage <= 49) {
		suspicion = 75;
	} else if (percentage <= 89) {
		suspicion = 25;
	} else if (percentage < 100) {
		suspicion = 15;
	} else {
		// Uma imitação perfeita pode chamar a atenção
		// do fazendeiro para investigar.
		suspicion = 55;
	}

	player.suspicion = suspicion;

	broadcast(room, {
		type: "imitation_updated",
		player_id: player.id,
		percentage: percentage,
		suspicion: suspicion
	});
}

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

		// Jogadores próximos podem chamar mais atenção.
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

	// A captura é individual.
	// Não altera o estado dos outros jogadores.
	if (getActivePlayers(room).length === 0) {
		broadcast(room, {
			type: "all_players_caught"
		});
	}

	sendRoomState(room);
}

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

	const elapsed = Math.max(0.05, (now - (player.lastMoveAt || now - 100)) / 1000);

	const maxDistance = PLAYER_SPEED_LIMIT * Math.min(elapsed, 0.5) + 25;

	const newDistance = distance(
		{ x: player.x, y: player.y },
		{ x: x, y: y }
	);

	// Limite simples de velocidade para evitar teleporte.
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

	// A vitória de um jogador não mata nem captura os outros.
	// O pão, entretanto, já foi coletado.
	sendRoomState(room);
}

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

	sendRoomState(room);
}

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

			updatePlayerPosition(room, player, message.x, message.y);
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

		if (
			room.status === "playing" &&
			now >= room.nextAnimalAt
		) {
			playNewAnimal(room);
			room.nextAnimalAt = now + ANIMAL_SOUND_INTERVAL;
		}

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
	console.log("WebSocket ativo");
});