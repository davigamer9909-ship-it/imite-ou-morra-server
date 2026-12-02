
extends Node

signal posicoes_atualizadas(jogadores: Array)
signal fazendeiro_atualizado(posicao: Vector3)

signal conectado
signal desconectado
signal erro_online(mensagem: String)

signal sala_criada(codigo: String)
signal sala_entrar(codigo: String)
signal sala_completa

signal jogador_entrou(dados: Dictionary)
signal jogador_saiu(id: String)
signal estado_sala_atualizado(dados: Dictionary)

signal partida_iniciada(dados: Dictionary)
signal animal_sorteado(animal: String, rodada: int)
signal tentativa_resultado(dados: Dictionary)
signal jogador_passou(id: String)
signal jogador_eliminado(id: String, motivo: String)
signal game_over(motivo: String)
signal todos_eliminados

signal jogador_capturado(id: String)
signal venceu
signal pao_pego(id: String)

signal mensagem_recebida(dados: Dictionary)
signal dados_recebidos(dados: Dictionary)

@export var endereco_servidor: String = "wss://imite-ou-morra-server.onrender.com"

var websocket: WebSocketPeer = WebSocketPeer.new()

var conectado_ao_servidor := false
var tentando_conectar := false

var meu_id := ""
var meu_nome := ""
var codigo_sala := ""
var sou_anfitriao := false

var partida_ativa := false
var animal_atual := ""
var rodada_atual := 0

var tentativas_restantes := 5
var tentativas_usadas := 0
var passou_rodada := false

var ultima_mensagem: Dictionary = {}


func _ready() -> void:
	set_process(true)


func _process(_delta: float) -> void:
	websocket.poll()

	var estado := websocket.get_ready_state()

	if estado == WebSocketPeer.STATE_OPEN:
		if not conectado_ao_servidor:
			conectado_ao_servidor = true
			tentando_conectar = false
			conectado.emit()

		while websocket.get_available_packet_count() > 0:
			var pacote := websocket.get_packet()
			_processar_mensagem(pacote.get_string_from_utf8())

	elif estado == WebSocketPeer.STATE_CLOSED:
		if conectado_ao_servidor or tentando_conectar:
			conectado_ao_servidor = false
			tentando_conectar = false
			partida_ativa = false
			desconectado.emit()


func conectar_servidor() -> void:
	if conectado_ao_servidor or tentando_conectar:
		return

	if endereco_servidor.strip_edges().is_empty():
		erro_online.emit("Configure o endereço do servidor.")
		return

	websocket = WebSocketPeer.new()

	var erro := websocket.connect_to_url(endereco_servidor)

	if erro != OK:
		erro_online.emit("Erro ao conectar: " + str(erro))
		return

	tentando_conectar = true


func desconectar_servidor() -> void:
	if websocket.get_ready_state() != WebSocketPeer.STATE_CLOSED:
		websocket.close()

	conectado_ao_servidor = false
	tentando_conectar = false
	partida_ativa = false

	meu_id = ""
	meu_nome = ""
	codigo_sala = ""
	sou_anfitriao = false

	_resetar_tentativas()


func enviar_dados(dados: Dictionary) -> void:
	if websocket.get_ready_state() != WebSocketPeer.STATE_OPEN:
		erro_online.emit("Você não está conectado ao servidor.")
		return

	var erro := websocket.send_text(JSON.stringify(dados))

	if erro != OK:
		erro_online.emit("Falha ao enviar dados: " + str(erro))


# ==========================================
# SALAS
# ==========================================

func criar_sala(nome: String) -> void:
	meu_nome = nome.strip_edges()

	if meu_nome.is_empty():
		erro_online.emit("Digite seu nome.")
		return

	if not conectado_ao_servidor:
		erro_online.emit("Conecte-se antes de criar uma sala.")
		return

	enviar_dados({
		"type": "create_room",
		"name": meu_nome
	})


func entrar_sala(codigo: String, nome: String) -> void:
	meu_nome = nome.strip_edges()
	codigo_sala = codigo.strip_edges().to_upper()

	if meu_nome.is_empty():
		erro_online.emit("Digite seu nome.")
		return

	if codigo_sala.is_empty():
		erro_online.emit("Digite o código da sala.")
		return

	if not conectado_ao_servidor:
		erro_online.emit("Conecte-se antes de entrar.")
		return

	enviar_dados({
		"type": "join_room",
		"code": codigo_sala,
		"name": meu_nome
	})


func entrar_sala_rapida(nome: String) -> void:
	meu_nome = nome.strip_edges()

	if meu_nome.is_empty():
		erro_online.emit("Digite seu nome.")
		return

	if not conectado_ao_servidor:
		erro_online.emit("Conecte-se antes de procurar uma sala.")
		return

	enviar_dados({
		"type": "quick_join",
		"name": meu_nome
	})


func iniciar_partida() -> void:
	if not conectado_ao_servidor:
		erro_online.emit("Você não está conectado.")
		return

	if codigo_sala.is_empty():
		erro_online.emit("Você não está em uma sala.")
		return

	if not sou_anfitriao:
		erro_online.emit("Somente o anfitrião pode iniciar.")
		return

	enviar_dados({
		"type": "start_game"
	})


func sair_sala() -> void:
	if conectado_ao_servidor and not codigo_sala.is_empty():
		enviar_dados({
			"type": "leave_room"
		})

	codigo_sala = ""
	sou_anfitriao = false
	partida_ativa = false

	_resetar_tentativas()


# ==========================================
# MOVIMENTO
# ==========================================

func enviar_movimento(posicao: Vector2) -> void:
	if not partida_ativa:
		return

	enviar_dados({
		"type": "move",
		"x": posicao.x,
		"y": posicao.y,
		"height": 2.374
	})


func enviar_movimento_3d(posicao: Vector3) -> void:
	if not partida_ativa:
		return

	enviar_dados({
		"type": "move",
		"x": posicao.x,
		"y": posicao.z,
		"height": posicao.y
	})


func enviar_posicao_fazendeiro(posicao: Vector3) -> void:
	if not partida_ativa:
		return

	enviar_dados({
		"type": "farmer_move",
		"x": posicao.x,
		"y": posicao.z
	})


# ==========================================
# JOGO
# ==========================================

func enviar_resultado_imitacao(perfeicao: float) -> void:
	if not partida_ativa or passou_rodada:
		return

	enviar_dados({
		"type": "imitation_result",
		"percentage": clampf(perfeicao, 0.0, 100.0)
	})


func pegar_pao() -> void:
	if not partida_ativa:
		return

	enviar_dados({
		"type": "pickup_bread"
	})


# ==========================================
# CHAT
# ==========================================

func enviar_chat(mensagem: String) -> void:
	var texto := mensagem.strip_edges()

	if texto.is_empty():
		return

	enviar_dados({
		"type": "chat",
		"message": texto
	})


# ==========================================
# RECEBER MENSAGENS
# ==========================================

func _processar_mensagem(texto: String) -> void:
	var json := JSON.new()

	if json.parse(texto) != OK:
		push_warning("Mensagem JSON inválida: " + texto)
		return

	if typeof(json.data) != TYPE_DICTIONARY:
		return

	var dados: Dictionary = json.data

	ultima_mensagem = dados
	dados_recebidos.emit(dados)

	var tipo := str(dados.get("type", ""))

	match tipo:
		"connected":
			var id_recebido := str(dados.get("id", ""))

			if not id_recebido.is_empty():
				meu_id = id_recebido

		"room_created":
			_atualizar_identidade(dados)
			codigo_sala = _obter_codigo_sala(dados)

			if not codigo_sala.is_empty():
				sala_criada.emit(codigo_sala)

		"room_joined", "quick_room_joined":
			_atualizar_identidade(dados)
			codigo_sala = _obter_codigo_sala(dados)

			if not codigo_sala.is_empty():
				sala_entrar.emit(codigo_sala)

		"positions_updated":
			var lista = dados.get("players", [])

			if typeof(lista) == TYPE_ARRAY:
				posicoes_atualizadas.emit(lista)

		"farmer_position":
			fazendeiro_atualizado.emit(Vector3(
				float(dados.get("x", 0.0)),
				0.0,
				float(dados.get("y", 0.0))
			))

		"player_joined":
			var jogador = dados.get("player", dados)

			if typeof(jogador) == TYPE_DICTIONARY:
				jogador_entrou.emit(jogador)

		"player_left":
			jogador_saiu.emit(str(dados.get("id", "")))

		"room_state":
			_atualizar_identidade(dados)

			var codigo := _obter_codigo_sala(dados)

			if not codigo.is_empty():
				codigo_sala = codigo

			_atualizar_estado_sala(dados)
			estado_sala_atualizado.emit(dados)

		"room_full":
			sala_completa.emit()

		"game_started":
			partida_ativa = true
			rodada_atual = int(dados.get("round", 1))
			animal_atual = str(dados.get("animal", ""))

			_resetar_tentativas()

			partida_iniciada.emit(dados)
			animal_sorteado.emit(animal_atual, rodada_atual)

		"animal_sound":
			animal_atual = str(dados.get("animal", animal_atual))
			rodada_atual = int(dados.get("round", rodada_atual))

			animal_sorteado.emit(animal_atual, rodada_atual)

		"imitation_attempt_result":
			_processar_resultado_tentativa(dados)

		"player_passed_round":
			var id_passou := str(dados.get("id", ""))

			if id_passou == meu_id:
				passou_rodada = true

			jogador_passou.emit(id_passou)

		"round_advanced":
			rodada_atual = int(dados.get("round", rodada_atual + 1))
			animal_atual = str(dados.get("animal", animal_atual))

			_resetar_tentativas()
			animal_sorteado.emit(animal_atual, rodada_atual)

		"player_eliminated":
			jogador_eliminado.emit(
				str(dados.get("id", "")),
				str(dados.get("reason", "eliminado"))
			)

		"game_over":
			partida_ativa = false
			game_over.emit(str(dados.get("reason", "game_over")))

		"all_players_caught":
			partida_ativa = false
			todos_eliminados.emit()

		"player_caught":
			jogador_capturado.emit(str(dados.get("id", "")))

		"win":
			partida_ativa = false
			venceu.emit()

		"bread_taken":
			pao_pego.emit(str(dados.get("id", "")))

		"chat":
			mensagem_recebida.emit(dados)

		"error":
			erro_online.emit(str(dados.get("message", "Erro desconhecido.")))

		_:
			pass


# ==========================================
# IDENTIDADE
# ==========================================

func _atualizar_identidade(dados: Dictionary) -> void:
	var id_recebido := str(
		dados.get("id", dados.get("player_id", ""))
	)

	if not id_recebido.is_empty():
		meu_id = id_recebido

	var nome_recebido := str(dados.get("name", ""))

	if not nome_recebido.is_empty():
		meu_nome = nome_recebido

	var host_id := str(
		dados.get("host_id", dados.get("hostId", ""))
	)

	if not host_id.is_empty() and not meu_id.is_empty():
		sou_anfitriao = host_id == meu_id
	elif dados.has("host"):
		sou_anfitriao = bool(dados.get("host", false))


func _obter_codigo_sala(dados: Dictionary) -> String:
	var codigo := str(
		dados.get(
			"code",
			dados.get(
				"roomCode",
				dados.get("room_code", codigo_sala)
			)
		)
	)

	return codigo.strip_edges().to_upper()


# ==========================================
# TENTATIVAS
# ==========================================

func _processar_resultado_tentativa(dados: Dictionary) -> void:
	var id_jogador := str(dados.get("id", ""))

	if id_jogador != meu_id:
		return

	tentativas_usadas = int(
		dados.get("attempts_used", tentativas_usadas)
	)

	tentativas_restantes = int(
		dados.get("attempts_left", tentativas_restantes)
	)

	passou_rodada = bool(dados.get("passed", false))

	tentativa_resultado.emit(dados)


func _atualizar_estado_sala(dados: Dictionary) -> void:
	var jogadores = dados.get("players", [])

	if typeof(jogadores) != TYPE_ARRAY:
		return

	for jogador in jogadores:
		if typeof(jogador) != TYPE_DICTIONARY:
			continue

		if str(jogador.get("id", "")) == meu_id:
			tentativas_restantes = int(
				jogador.get("attempts_left", tentativas_restantes)
			)

			tentativas_usadas = int(
				jogador.get("attempts_used", tentativas_usadas)
			)

			passou_rodada = bool(
				jogador.get("passed_round", passou_rodada)
			)
			break


func _resetar_tentativas() -> void:
	tentativas_restantes = 5
	tentativas_usadas = 0
	passou_rodada = false
