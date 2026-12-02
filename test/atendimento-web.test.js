const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { AtendimentoStore, createAtendimentoServer } = require("../atendimento-web");
const {
  canAssumeInDepartment,
  claimTicket,
} = require("../ticket-workflow");

function createStore(tickets, filePath) {
  const store = Object.create(AtendimentoStore.prototype);
  store.tickets = tickets;
  store.conversations = {};
  store.filePath = filePath;
  return store;
}

test("persists and restores messages while retaining active tickets", (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sintet-atendimento-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "atendimentos.json");
  const contactId = "5563999999999@c.us";
  const tickets = {
    [contactId]: {
      protocolo: "123456",
      contatoId: contactId,
      status: "em processo",
      inicio: new Date(),
      mensagensCliente: [],
    },
  };
  const store = createStore(tickets, filePath);

  store.addMessage(contactId, {
    origem: "trabalhador",
    texto: "Preciso de atendimento.",
    data: new Date(),
  });

  const restored = createStore({}, filePath);
  restored.load();
  assert.equal(restored.tickets[contactId].status, "em processo");
  assert.equal(restored.getMessages(contactId)[0].texto, "Preciso de atendimento.");
  assert.equal(restored.getMessages(contactId)[0].origem, "trabalhador");
  assert.equal(restored.getMessages(contactId, "123456")[0].protocoloTicket, "123456");
});

test("migrates legacy mensagensCliente into protocol history without retaining a second source", (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sintet-migracao-historico-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "atendimentos.json");
  const contactId = "worker@c.us";
  fs.writeFileSync(filePath, JSON.stringify({
    tickets: {
      [contactId]: {
        protocolo: "123456",
        contatoId: contactId,
        status: "aberto",
        mensagensCliente: [
          { id: "legacy-1", origem: "cliente", texto: "Histórico legado.", data: new Date().toISOString() },
        ],
      },
    },
    conversations: { [contactId]: [] },
  }));
  const store = createStore({}, filePath);

  store.load();
  assert.equal(store.getMessages(contactId, "123456").length, 1);
  assert.equal(store.getMessages(contactId, "123456")[0].texto, "Histórico legado.");
  assert.equal(store.tickets[contactId].mensagensCliente, undefined);
});

test("keeps conversations associated with their respective tickets", (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sintet-historicos-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const contactId = "worker@c.us";
  const store = createStore({}, path.join(directory, "atendimentos.json"));

  store.addMessage(contactId, { origem: "trabalhador", texto: "Conversa antes do primeiro ticket." });
  store.tickets[contactId] = {
    protocolo: "111111",
    contatoId: contactId,
    status: "aberto",
    mensagensCliente: [],
  };
  store.associateMessages(contactId, "111111");
  store.addMessage(contactId, { origem: "chatbot", texto: "Primeiro atendimento." });
  store.tickets[contactId].status = "fechado";
  store.addMessage(contactId, { origem: "trabalhador", texto: "Nova conversa após encerramento." });

  store.tickets[contactId] = {
    protocolo: "222222",
    contatoId: contactId,
    status: "aberto",
    mensagensCliente: [],
  };
  store.associateMessages(contactId, "222222");
  store.addMessage(contactId, { origem: "chatbot", texto: "Segundo atendimento." });

  assert.deepEqual(
    store.getMessages(contactId, "111111").map((message) => message.texto),
    ["Conversa antes do primeiro ticket.", "Primeiro atendimento."]
  );
  assert.deepEqual(
    store.getMessages(contactId, "222222").map((message) => message.texto),
    ["Nova conversa após encerramento.", "Segundo atendimento."]
  );
});

test("prunes closed records older than 30 days but preserves active tickets", (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sintet-retencao-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const oldDate = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  const closedContact = "closed@c.us";
  const activeContact = "active@c.us";
  const tickets = {
    [closedContact]: {
      contatoId: closedContact,
      status: "fechado",
      fechadoEm: oldDate,
    },
    [activeContact]: {
      protocolo: "active-ticket",
      contatoId: activeContact,
      status: "aberto",
      inicio: oldDate,
    },
  };
  const store = createStore(tickets, path.join(directory, "atendimentos.json"));
  store.conversations = {
    [closedContact]: [{ texto: "expirada", data: oldDate }],
    [activeContact]: [{ texto: "em andamento", data: oldDate, protocoloTicket: "active-ticket" }],
  };

  assert.equal(store.prune(), true);
  assert.equal(tickets[closedContact], undefined);
  assert.ok(tickets[activeContact]);
  assert.equal(store.conversations[closedContact], undefined);
  assert.ok(store.conversations[activeContact]);
});

test("serves the dashboard and manages a ticket through its API", async (context) => {
  const contactId = "5563999999999@c.us";
  const ticket = {
    protocolo: "654321",
    contatoId: contactId,
    cliente: "Trabalhador de teste",
    necessidade: "Filiação",
    setor: "filiacao",
    departamento: "filiacao@g.us",
    status: "aberto",
    inicio: new Date(),
    mensagensCliente: [],
    eventos: [],
  };
  const tickets = { [contactId]: ticket };
  const atendimentosHumanos = {};
  const history = {};
  const sentMessages = [];
  const store = {
    getMessages: (id) => history[id] || [],
    addMessage(id, message) {
      const entry = { ...message, id: `${Date.now()}-${Math.random()}`, data: new Date().toISOString() };
      (history[id] || (history[id] = [])).push(entry);
      return entry;
    },
    addEvent(target, type, text, attendant) {
      const event = { tipo: type, texto: text, remetente: attendant, data: new Date().toISOString() };
      target.eventos.push(event);
      this.addMessage(target.contatoId, { origem: "evento", texto: text, remetente: attendant });
    },
    associateMessages(id, protocol) {
      for (const message of history[id] || []) {
        if (!message.protocoloTicket) message.protocoloTicket = protocol;
      }
    },
    save() {},
  };
  const server = createAtendimentoServer({
    client: { sendMessage: async (...args) => sentMessages.push(args) },
    tickets,
    atendimentoHumano: atendimentosHumanos,
    store,
    groups: {
      filiacao: "filiacao@g.us",
      financeiro: "financeiro@g.us",
    },
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const request = async (route, body) => fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const page = await fetch(baseUrl);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Central de Atendimento/);

  const list = await fetch(`${baseUrl}/api/tickets`);
  assert.equal((await list.json())[0].protocolo, "654321");

  let response = await request("/api/tickets/654321/close", { atendente: "Maria" });
  assert.equal(response.status, 403);
  assert.equal(ticket.status, "aberto");
  assert.equal(sentMessages.length, 0);

  response = await request("/api/tickets/654321", { atendente: "Maria", texto: "Resposta sem assumir." });
  assert.equal(response.status, 409);
  assert.equal(sentMessages.length, 0);

  response = await request("/api/tickets/654321/assume", { atendente: "Maria" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "em processo");
  assert.equal(atendimentosHumanos[contactId], true);

  response = await request("/api/tickets/654321", { atendente: "Maria", texto: "Olá, vou ajudar." });
  assert.equal(response.status, 200);
  assert.equal(history[contactId].some((message) => message.origem === "atendente"), true);

  response = await request("/api/tickets/654321/close", { atendente: "João" });
  assert.equal(response.status, 403);
  assert.equal(ticket.status, "em processo");
  const sentMessageCountBeforeUnauthorizedReply = sentMessages.length;
  response = await request("/api/tickets/654321", { atendente: "João", texto: "Resposta não autorizada." });
  assert.equal(response.status, 403);
  assert.equal(sentMessages.length, sentMessageCountBeforeUnauthorizedReply);

  const sentMessageCount = sentMessages.length;
  response = await request("/api/tickets/654321/transfer", { setor: "filiacao", atendente: "Maria" });
  assert.equal(response.status, 409);
  assert.equal(ticket.setor, "filiacao");
  assert.equal(sentMessages.length, sentMessageCount);

  const protocol = ticket.protocolo;
  const historyBeforeTransfer = history[contactId].map((message) => message.texto);
  response = await request("/api/tickets/654321/transfer", { setor: "financeiro", atendente: "Maria" });
  assert.equal(response.status, 200);
  const transferResult = await response.json();
  assert.equal(ticket.setor, "financeiro");
  assert.equal(ticket.departamento, "financeiro@g.us");
  assert.equal(ticket.status, "aberto");
  assert.equal(ticket.atendente, undefined);
  assert.equal(ticket.atendenteId, undefined);
  assert.equal(ticket.protocolo, protocol);
  assert.equal(sentMessages.some(([destination]) => destination === "financeiro@g.us"), true);
  assert.equal(ticket.eventos.some((event) => event.tipo === "transferido"), true);
  assert.deepEqual(
    transferResult.historico.filter((message) => historyBeforeTransfer.includes(message.texto)).map((message) => message.texto),
    historyBeforeTransfer
  );
  assert.equal(canAssumeInDepartment(ticket, "filiacao@g.us"), false);
  assert.equal(canAssumeInDepartment(ticket, "financeiro@g.us"), true);
  assert.equal(claimTicket(ticket, "João", "wa:joao"), true);
  assert.equal(ticket.status, "em processo");
  assert.equal(ticket.atendente, "João");

  response = await request("/api/tickets/654321/close", { atendente: "João" });
  assert.equal((await response.json()).status, "fechado");
  assert.equal(ticket.encerradoPor, "João");
  assert.equal(atendimentosHumanos[contactId], undefined);

  response = await request("/api/tickets/654321/reopen", { atendente: "Maria" });
  assert.equal((await response.json()).status, "aberto");
  assert.equal(atendimentosHumanos[contactId], true);
  assert.equal(ticket.protocolo, protocol);
  assert.equal(history[contactId].some((message) => historyBeforeTransfer.includes(message.texto)), true);
});

test("keeps assignment unchanged when WhatsApp transfer notification fails", async (context) => {
  const contactId = "worker@c.us";
  const ticket = {
    protocolo: "777777",
    contatoId: contactId,
    cliente: "Trabalhador",
    setor: "filiacao",
    departamento: "filiacao@g.us",
    status: "em processo",
    atendente: "Maria",
    atendenteId: "wa:maria",
    inicio: new Date(),
    mensagensCliente: [],
    eventos: [],
  };
  const tickets = { [contactId]: ticket };
  const store = {
    getMessages: () => [],
    addEvent() {
      assert.fail("A transferência não deve ser registrada quando a notificação falha.");
    },
    save() {},
  };
  const server = createAtendimentoServer({
    client: { sendMessage: async () => { throw new Error("WhatsApp indisponível"); } },
    tickets,
    atendimentoHumano: { [contactId]: true },
    store,
    groups: { filiacao: "filiacao@g.us", financeiro: "financeiro@g.us" },
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/tickets/777777/transfer`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ setor: "financeiro", atendente: "Maria" }),
    }
  );

  assert.equal(response.status, 500);
  assert.equal(ticket.setor, "filiacao");
  assert.equal(ticket.departamento, "filiacao@g.us");
  assert.equal(ticket.status, "em processo");
  assert.equal(ticket.atendente, "Maria");
  assert.equal(ticket.atendenteId, "wa:maria");
});

test("reopening an older ticket does not leave duplicate ticket entries", async (context) => {
  const contactId = "worker@c.us";
  const olderTicket = {
    protocolo: "111111",
    contatoId: contactId,
    status: "fechado",
    inicio: new Date(),
    mensagensCliente: [],
    eventos: [],
  };
  const latestTicket = {
    protocolo: "222222",
    contatoId: contactId,
    status: "fechado",
    inicio: new Date(),
    mensagensCliente: [],
    eventos: [],
  };
  const tickets = {
    [`${contactId}#111111`]: olderTicket,
    [contactId]: latestTicket,
  };
  const store = {
    getMessages: () => [],
    associateMessages() {},
    addEvent(ticket, type, text, attendant) {
      ticket.eventos.push({ tipo: type, texto: text, remetente: attendant });
    },
    save() {},
  };
  const server = createAtendimentoServer({
    client: { sendMessage: async () => {} },
    tickets,
    atendimentoHumano: {},
    store,
    groups: {},
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${baseUrl}/api/tickets/111111/reopen`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ atendente: "Maria" }),
  });

  assert.equal(response.status, 200);
  assert.equal(tickets[contactId], olderTicket);
  assert.equal(tickets[`${contactId}#111111`], undefined);
  assert.equal(tickets[`${contactId}#222222`], latestTicket);
  const list = await fetch(`${baseUrl}/api/tickets`);
  const listedTickets = await list.json();
  assert.equal(listedTickets.filter((ticket) => ticket.protocolo === "111111").length, 1);
  assert.equal(listedTickets.filter((ticket) => ticket.protocolo === "222222").length, 1);
});
