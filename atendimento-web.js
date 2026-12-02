const fs = require("fs");
const http = require("http");
const path = require("path");
const {
  claimTicket,
  closeTicket,
  isConfiguredWhatsAppGroup,
  isAssignedToAttendant,
  transferTicket,
} = require("./ticket-workflow");

const RETENTION_DAYS = 30;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
const SECTORS = [
  { key: "filiacao", label: "Filiação" },
  { key: "cadastro", label: "Atualização de dados" },
  { key: "carteirinha", label: "Carteirinha" },
  { key: "clube", label: "Clube e reservas" },
  { key: "hospedagem", label: "Hospedagem" },
  { key: "juridico", label: "Jurídico" },
  { key: "financeiro", label: "Financeiro" },
  { key: "comunicacao", label: "Comunicação institucional" },
  { key: "palmas", label: "SINTET Palmas" },
  { key: "geral", label: "Atendimento geral" },
];
const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
};

class AtendimentoStore {
  constructor(tickets) {
    this.tickets = tickets;
    this.filePath = path.join(__dirname, "data", "atendimentos.json");
    this.conversations = {};
    this.load();
  }

  load() {
    if (!fs.existsSync(this.filePath)) return;

    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch (error) {
      throw new Error(`Não foi possível ler ${this.filePath}: ${error.message}`);
    }

    if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
      throw new Error(`Arquivo de atendimentos inválido: ${this.filePath}`);
    }

    this.conversations =
      saved.conversations && typeof saved.conversations === "object"
        ? saved.conversations
        : {};

    if (saved.tickets && typeof saved.tickets === "object") {
      for (const [contactId, ticketData] of Object.entries(saved.tickets)) {
        if (!ticketData || typeof ticketData !== "object") continue;
        const ticket = { ...ticketData, contatoId: ticketData.contatoId || contactId };
        const ticketKey = ticket.contatoId === contactId
          ? contactId
          : `${ticket.contatoId}#${ticket.protocolo}`;
        ticket.inicio = new Date(ticket.inicio || Date.now());
        if (ticket.fechadoEm) ticket.fechadoEm = new Date(ticket.fechadoEm);
        if (!Array.isArray(ticket.mensagensCliente)) ticket.mensagensCliente = [];
        if (!Array.isArray(ticket.eventos)) ticket.eventos = [];
        this.tickets[ticketKey] = ticket;

        if ((!Array.isArray(this.conversations[ticket.contatoId]) || !this.conversations[ticket.contatoId].length) &&
          ticket.mensagensCliente.length) {
          this.conversations[ticket.contatoId] = ticket.mensagensCliente.map((item) => ({
            id: item.id,
            origem:
              item.origem === "cliente" || item.origem === "cliente_aguardando_assuncao"
                ? "trabalhador"
                : item.origem === "atendente"
                  ? "atendente"
                  : item.origem === "sistema"
                    ? "evento"
                    : "chatbot",
            texto: item.texto,
            remetente: item.remetente || "",
            data: item.data || new Date().toISOString(),
            protocoloTicket: ticket.protocolo,
          }));
        }
        delete ticket.mensagensCliente;
      }
    }

    for (const [contactId, ticket] of Object.entries(this.tickets)) {
      if (ticket.contatoId !== contactId || ticket.status === "fechado") continue;
      for (const message of this.conversations[contactId] || []) {
        if (!message.protocoloTicket) message.protocoloTicket = ticket.protocolo;
      }
    }

    if (this.prune()) this.save();
  }

  addMessage(contactId, message) {
    if (!contactId || !message || !String(message.texto || "").trim()) return null;

    const messages = this.conversations[contactId] || (this.conversations[contactId] = []);
    if (message.id && messages.some((item) => item.id === message.id)) return null;

    const activeTicket = message.protocoloTicket
      ? Object.values(this.tickets).find((item) => item.contatoId === contactId && String(item.protocolo) === String(message.protocoloTicket))
      : this.tickets[contactId] && this.tickets[contactId].status !== "fechado"
        ? this.tickets[contactId]
        : null;
    const entry = {
      id: message.id || `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      origem: message.origem || "chatbot",
      texto: String(message.texto).trim(),
      remetente: message.remetente || "",
      data: message.data ? new Date(message.data).toISOString() : new Date().toISOString(),
      protocoloTicket: message.protocoloTicket || activeTicket?.protocolo || "",
    };
    messages.push(entry);
    messages.sort((a, b) => new Date(a.data) - new Date(b.data));

    const ticket = activeTicket;
    if (ticket) {
      ticket.ultimaInteracao = entry.data;
    }

    this.save();
    return entry;
  }

  createTicket(ticket) {
    const contactId = ticket.contatoId;
    const previousTicket = this.tickets[contactId];
    if (previousTicket && previousTicket.status !== "fechado") {
      throw new Error("Já existe um atendimento em andamento para este trabalhador.");
    }

    const archivedKey = previousTicket ? `${contactId}#${previousTicket.protocolo}` : "";
    const previousArchivedTicket = archivedKey ? this.tickets[archivedKey] : undefined;
    const previousConversation = this.conversations[contactId];
    const conversationSnapshot = Array.isArray(previousConversation)
      ? previousConversation.map((message) => ({ ...message }))
      : null;
    const previousEvents = Array.isArray(ticket.eventos) ? [...ticket.eventos] : [];
    const previousLastInteraction = ticket.ultimaInteracao;
    const conversation = previousConversation || (this.conversations[contactId] = []);
    const event = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      tipo: "criado",
      texto: `Solicitação aberta para: ${ticket.necessidade || "Atendimento geral"}.`,
      remetente: "",
      data: new Date().toISOString(),
    };

    if (previousTicket) this.tickets[archivedKey] = previousTicket;
    this.tickets[contactId] = ticket;
    for (const message of conversation) {
      if (!message.protocoloTicket) message.protocoloTicket = String(ticket.protocolo);
    }
    ticket.eventos = [...previousEvents, event];
    ticket.ultimaInteracao = event.data;
    conversation.push({
      ...event,
      origem: "evento",
      protocoloTicket: String(ticket.protocolo),
    });
    conversation.sort((a, b) => new Date(a.data) - new Date(b.data));

    try {
      this.save();
    } catch (error) {
      if (previousTicket) this.tickets[contactId] = previousTicket;
      else delete this.tickets[contactId];
      if (archivedKey) {
        if (previousArchivedTicket) this.tickets[archivedKey] = previousArchivedTicket;
        else delete this.tickets[archivedKey];
      }
      if (conversationSnapshot) this.conversations[contactId] = conversationSnapshot;
      else delete this.conversations[contactId];
      ticket.eventos = previousEvents;
      if (previousLastInteraction === undefined) delete ticket.ultimaInteracao;
      else ticket.ultimaInteracao = previousLastInteraction;
      throw error;
    }
    return event;
  }

  addEvent(ticket, type, description, attendant = "") {
    const event = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      tipo: type,
      texto: description,
      remetente: attendant,
      data: new Date().toISOString(),
    };
    if (!Array.isArray(ticket.eventos)) ticket.eventos = [];
    ticket.eventos.push(event);
    ticket.ultimaInteracao = event.data;
    this.addMessage(ticket.contatoId, {
      id: event.id,
      origem: "evento",
      texto: description,
      remetente: attendant,
      data: event.data,
      protocoloTicket: ticket.protocolo,
    });
    return event;
  }

  associateMessages(contactId, protocol) {
    const messages = this.conversations[contactId] || [];
    for (const message of messages) {
      if (!message.protocoloTicket) message.protocoloTicket = String(protocol);
    }
    this.save();
  }

  getMessages(contactId, protocol) {
    const messages = this.conversations[contactId] || [];
    return protocol
      ? messages.filter((message) => String(message.protocoloTicket) === String(protocol))
      : messages;
  }

  save() {
    this.prune();
    const directory = path.dirname(this.filePath);
    fs.mkdirSync(directory, { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    const data = {
      version: 1,
      updatedAt: new Date().toISOString(),
      tickets: this.tickets,
      conversations: this.conversations,
    };

    try {
      fs.writeFileSync(temporaryPath, JSON.stringify(data, null, 2), "utf8");
      fs.renameSync(temporaryPath, this.filePath);
    } catch (error) {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      throw new Error(`Não foi possível salvar o histórico: ${error.message}`);
    }
  }

  prune() {
    const cutoff = Date.now() - RETENTION_MS;
    let changed = false;
    const activeProtocols = new Set();

    for (const [contactId, ticket] of Object.entries(this.tickets)) {
      const active = ticket.status !== "fechado";
      if (active) {
        activeProtocols.add(String(ticket.protocolo));
        continue;
      }
      const closedAt = new Date(ticket.fechadoEm || ticket.ultimaInteracao || ticket.inicio).getTime();
      if (Number.isFinite(closedAt) && closedAt < cutoff) {
        delete this.tickets[contactId];
        changed = true;
      }
    }

    for (const [contactId, messages] of Object.entries(this.conversations)) {
      if (!Array.isArray(messages)) {
        delete this.conversations[contactId];
        changed = true;
        continue;
      }
      const retained = messages.filter((message) => {
        const timestamp = new Date(message.data).getTime();
        return Number.isFinite(timestamp) &&
          (activeProtocols.has(String(message.protocoloTicket)) || timestamp >= cutoff);
      });
      if (retained.length !== messages.length) changed = true;
      if (retained.length) this.conversations[contactId] = retained;
      else {
        delete this.conversations[contactId];
        changed = true;
      }
    }
    return changed;
  }
}

function createAtendimentoServer({ client, tickets, atendimentoHumano, store, groups }) {
  const publicDirectory = path.join(__dirname, "public");
  const getTicket = (protocol) =>
    Object.entries(tickets)
      .filter(([, ticket]) => String(ticket.protocolo) === String(protocol))
      .map(([contactId, ticket]) => [ticket.contatoId || contactId, ticket])[0];
  const sectorOptions = SECTORS.map((sector) => ({
    ...sector,
    available: isConfiguredWhatsAppGroup(groups[sector.key]),
  }));
  for (const ticket of Object.values(tickets)) {
    if (ticket.setor) continue;
    const sector = SECTORS.find((item) =>
      isConfiguredWhatsAppGroup(groups[item.key]) && groups[item.key] === ticket.departamento
    );
    if (sector) ticket.setor = sector.key;
  }

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Cache-Control", "no-store");

    if (request.method === "GET" && url.pathname === "/api/tickets") {
      const results = Object.entries(tickets)
        .map(([contactId, ticket]) => serializeTicket(ticket.contatoId || contactId, ticket, store))
        .sort((a, b) => new Date(b.ultimaInteracao || b.inicio) - new Date(a.ultimaInteracao || a.inicio));
      return sendJson(response, 200, results);
    }

    if (request.method === "GET" && url.pathname === "/api/sectors") {
      return sendJson(response, 200, sectorOptions);
    }

    const ticketRoute = url.pathname.match(/^\/api\/tickets\/([^/]+)(?:\/(assume|transfer|close|reopen|messages))?$/);
    if (ticketRoute) {
      const protocol = decodeURIComponent(ticketRoute[1]);
      const action = ticketRoute[2] || "";
      const result = getTicket(protocol);
      if (!result) return sendJson(response, 404, { error: "Atendimento não encontrado." });
      const [contactId, ticket] = result;

      if (request.method === "GET" && action === "") {
        return sendJson(response, 200, serializeTicket(contactId, ticket, store, true));
      }
      if (request.method === "GET" && action === "messages") {
        return sendJson(response, 200, store.getMessages(contactId, ticket.protocolo));
      }
      if (request.method !== "POST") {
        return sendJson(response, 405, { error: "Método não permitido." });
      }

      let payload;
      try {
        payload = await readJson(request);
      } catch (error) {
        return sendJson(response, error.statusCode || 400, { error: error.message });
      }

      if (action === "assume") {
        const attendant = cleanText(payload.atendente, 80);
        if (!attendant) return sendJson(response, 400, { error: "Informe o nome do atendente." });
        if (ticket.status === "fechado") return sendJson(response, 409, { error: "Reabra o atendimento antes de assumi-lo." });
        if (ticket.status === "em processo") {
          return sendJson(response, 409, { error: `Atendimento já assumido por ${ticket.atendente || "outro atendente"}.` });
        }
        if (!claimTicket(ticket, attendant, `web:${attendant}`)) {
          return sendJson(response, 409, { error: "Este atendimento não está disponível para assumir." });
        }
        atendimentoHumano[contactId] = true;
        store.addEvent(ticket, "assumido", `Atendimento assumido por ${attendant}.`, attendant);
      } else if (action === "transfer") {
        const attendant = cleanText(payload.atendente, 80);
        if (!isAssignedToAttendant(ticket, attendant)) {
          return sendJson(response, 403, { error: "Somente o atendente responsável pode transferir este atendimento." });
        }
        const sector = SECTORS.find((item) => item.key === payload.setor);
        if (!sector) return sendJson(response, 400, { error: "Setor inválido." });
        if (!isConfiguredWhatsAppGroup(groups[sector.key])) {
          return sendJson(response, 409, { error: `O setor ${sector.label} não possui grupo WhatsApp configurado.` });
        }
        if (ticket.setor === sector.key || ticket.departamento === groups[sector.key]) {
          return sendJson(response, 409, { error: "O atendimento já pertence a esse setor." });
        }
        await client.sendMessage(
          groups[sector.key],
          `📩 *TICKET TRANSFERIDO*\n\n🎫 Protocolo: #${ticket.protocolo}\n👤 Trabalhador: ${ticket.cliente}\n📌 Demanda: ${ticket.necessidade || "Atendimento geral"}\n\nPara assumir: /assumir ${ticket.protocolo}`
        );
        transferTicket(ticket, sector.key, groups[sector.key]);
        atendimentoHumano[contactId] = true;
        store.addEvent(ticket, "transferido", `Atendimento transferido para ${sector.label}.`, attendant);
      } else if (action === "close") {
        const attendant = cleanText(payload.atendente, 80);
        if (!isAssignedToAttendant(ticket, attendant)) {
          return sendJson(response, 403, { error: "Somente o atendente responsável pode encerrar este atendimento." });
        }
        await client.sendMessage(contactId, "✅ Seu atendimento foi encerrado.\n\n🤖 O atendimento automático foi reativado.");
        closeTicket(ticket, attendant);
        delete atendimentoHumano[contactId];
        store.addEvent(ticket, "encerrado", `Atendimento encerrado${ticket.encerradoPor ? ` por ${ticket.encerradoPor}` : ""}.`, ticket.encerradoPor);
      } else if (action === "reopen") {
        if (ticket.status !== "fechado") return sendJson(response, 409, { error: "Este atendimento não está finalizado." });
        const currentTicket = tickets[contactId];
        if (currentTicket && currentTicket !== ticket && currentTicket.status !== "fechado") {
          return sendJson(response, 409, { error: "Já existe outro atendimento em andamento para este trabalhador." });
        }
        if (currentTicket && currentTicket !== ticket) {
          tickets[`${contactId}#${currentTicket.protocolo}`] = currentTicket;
        }
        for (const [key, candidate] of Object.entries(tickets)) {
          if (candidate === ticket && key !== contactId) delete tickets[key];
        }
        tickets[contactId] = ticket;
        ticket.status = "aberto";
        delete ticket.fechadoEm;
        delete ticket.encerradoPor;
        ticket.atendente = undefined;
        ticket.atendenteId = undefined;
        atendimentoHumano[contactId] = true;
        store.associateMessages(contactId, ticket.protocolo);
        store.addEvent(ticket, "reaberto", `Atendimento reaberto por ${cleanText(payload.atendente, 80) || "atendente"}.`, cleanText(payload.atendente, 80));
      } else if (action === "") {
        const text = cleanText(payload.texto, 4000);
        const attendant = cleanText(payload.atendente, 80);
        if (!text) return sendJson(response, 400, { error: "Digite uma mensagem antes de enviar." });
        if (!isAssignedToAttendant(ticket, attendant)) {
          if (ticket.status === "em processo") {
            return sendJson(response, 403, { error: "Somente o atendente responsável pode responder a este atendimento." });
          }
          return sendJson(response, 409, {
            error: ticket.status === "fechado"
              ? "Reabra o atendimento antes de responder."
              : "Assuma este atendimento antes de responder.",
          });
        }
        await client.sendMessage(contactId, `*${attendant}*\n\n${text}`);
        store.addMessage(contactId, {
          origem: "atendente",
          remetente: attendant,
          texto: text,
          protocoloTicket: ticket.protocolo,
        });
      } else {
        return sendJson(response, 404, { error: "Ação não encontrada." });
      }

      store.save();
      return sendJson(response, 200, serializeTicket(contactId, ticket, store, true));
    }

    if (request.method === "GET" && STATIC_FILES[url.pathname]) {
      const [fileName, contentType] = STATIC_FILES[url.pathname];
      try {
        const content = fs.readFileSync(path.join(publicDirectory, fileName));
        response.writeHead(200, { "Content-Type": contentType });
        return response.end(content);
      } catch (error) {
        console.error(`Falha ao carregar ${fileName}:`, error);
        return sendJson(response, 500, { error: "Não foi possível carregar a interface." });
      }
    }

      return sendJson(response, 404, { error: "Rota não encontrada." });
    } catch (error) {
      console.error("Erro na central de atendimento:", error);
      if (!response.headersSent) {
        return sendJson(response, 500, { error: "Não foi possível concluir a operação." });
      }
      response.destroy();
    }
  });

  return server;
}

function serializeTicket(contactId, ticket, store, includeMessages = false) {
  const sector = SECTORS.find((item) => item.key === ticket.setor);
  const history = store.getMessages(contactId, ticket.protocolo);
  const lastMessage = history[history.length - 1];
  const data = {
    protocolo: String(ticket.protocolo),
    contatoId: contactId,
    cliente: ticket.cliente || "Não informado",
    telefone: contactId.replace(/@c\.us$/, ""),
    necessidade: ticket.necessidade || "Atendimento geral",
    setor: sector ? sector.key : "",
    setorNome: sector ? sector.label : "Não identificado",
    departamento: ticket.departamento,
    status: ticket.status || "aberto",
    atendente: ticket.atendente || "",
    inicio: ticket.inicio,
    ultimaInteracao: ticket.ultimaInteracao || ticket.inicio,
    fechadoEm: ticket.fechadoEm || null,
    encerradoPor: ticket.encerradoPor || "",
    ultimaMensagem: lastMessage ? lastMessage.texto : "",
    mensagens: history.length,
  };
  if (includeMessages) {
    data.historico = history;
    data.eventos = Array.isArray(ticket.eventos) ? ticket.eventos : [];
  }
  return data;
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let tooLarge = false;
    request.on("data", (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (body.length > 16 * 1024) {
        tooLarge = true;
        body = "";
      }
    });
    request.on("end", () => {
      if (tooLarge) {
        const error = new Error("Requisição muito grande.");
        error.statusCode = 413;
        reject(error);
        return;
      }
      try {
        const parsed = body ? JSON.parse(body) : {};
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("O conteúdo da requisição deve ser um objeto JSON.");
        }
        resolve(parsed);
      } catch {
        const error = new Error("JSON inválido ou em formato incorreto.");
        error.statusCode = 400;
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

module.exports = { AtendimentoStore, createAtendimentoServer };
