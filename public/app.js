const STORAGE_KEYS = {
  attendant: "sintet-attendant",
  filter: "sintet-ticket-filter",
  sector: "sintet-sector-filter",
  cache: "sintet-attendance-cache",
};
const CACHE_RETENTION = 30 * 24 * 60 * 60 * 1000;

const elements = Object.fromEntries(
  [
    "attendantButton", "attendantInitials", "attendantLabel", "connectionLabel", "welcomeOverlay",
    "welcomeForm", "welcomeTitle", "attendantName", "logoutButton", "ticketList",
    "totalCount", "countTodos", "countAguardando", "countAtendimento", "searchInput", "sectorFilter",
    "refreshButton", "conversationEmpty", "conversationContent", "chatAvatar",
    "chatName", "chatPhone", "chatProtocol", "chatStatus", "chatSector",
    "chatAssignee", "assumeButton", "messageArea", "messageForm", "messageInput",
    "sendButton", "composerHint", "detailsPanel", "detailsToggle", "closeDetails",
    "backToList", "detailsAvatar", "detailsName", "detailsPhone", "detailsProtocol",
    "copyProtocolButton", "copyPhoneButton",
    "detailsNeed", "detailsSector", "detailsStatus", "detailsAttendant", "detailsOpened",
    "sectorSelect", "transferButton", "closeButton", "reopenButton", "toastRegion",
  ].map((id) => [id, document.getElementById(id)])
);

let attendant = localStorage.getItem(STORAGE_KEYS.attendant) || "";
let tickets = [];
let sectors = [];
let activeProtocol = "";
let activeTicket = null;
let currentFilter = localStorage.getItem(STORAGE_KEYS.filter) || "todos";
let currentSector = localStorage.getItem(STORAGE_KEYS.sector) || "";
let cachedConversations = {};
let requestInProgress = false;
let ticketListInProgress = false;
let sectorsInProgress = false;
let conversationRefresh = null;
let ticketListTimer = null;
let conversationTimer = null;

function readCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.cache) || "null");
    if (!saved || typeof saved !== "object") return;
    const validTickets = Array.isArray(saved.tickets) ? saved.tickets : [];
    tickets = validTickets.filter((ticket) => {
      if (ticket.status !== "fechado") return true;
      const lastActivity = new Date(ticket.fechadoEm || ticket.ultimaInteracao || ticket.inicio).getTime();
      return Number.isFinite(lastActivity) && Date.now() - lastActivity <= CACHE_RETENTION;
    });
    cachedConversations = saved.conversations && typeof saved.conversations === "object"
      ? saved.conversations
      : {};
    for (const [protocol, conversation] of Object.entries(cachedConversations)) {
      const ticket = tickets.find((item) => item.protocolo === protocol);
      const active = ticket && ticket.status !== "fechado";
      const retained = Array.isArray(conversation)
        ? conversation.filter((message) => {
          const activity = new Date(message.data).getTime();
          return Number.isFinite(activity) && (active || Date.now() - activity <= CACHE_RETENTION);
        })
        : [];
      if (retained.length) cachedConversations[protocol] = retained;
      else delete cachedConversations[protocol];
    }
  } catch (error) {
    console.error("Cache local de atendimentos inválido:", error);
    localStorage.removeItem(STORAGE_KEYS.cache);
  }
}

function saveCache() {
  try {
    localStorage.setItem(STORAGE_KEYS.cache, JSON.stringify({
      savedAt: new Date().toISOString(),
      tickets,
      conversations: cachedConversations,
    }));
  } catch (error) {
    console.error("Não foi possível salvar o cache local:", error);
    showToast("Não foi possível atualizar o cache do navegador. Verifique o espaço disponível.");
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("A central retornou uma resposta inválida.");
  }
  if (!response.ok) throw new Error(result.error || "Não foi possível concluir a operação.");
  return result;
}

function saveAttendant(name) {
  attendant = name.trim();
  localStorage.setItem(STORAGE_KEYS.attendant, attendant);
  elements.attendantLabel.textContent = attendant;
  elements.attendantInitials.textContent = initials(attendant);
}

function initials(name) {
  const parts = String(name || "WT").trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((part) => part[0].toLocaleUpperCase("pt-BR")).join("") || "WT";
}

function showWelcome(isChanging = false) {
  elements.welcomeTitle.textContent = isChanging
    ? "Alterar identificação"
    : "Bem-vindo ao atendimento SINTET";
  elements.attendantName.value = isChanging ? attendant : "";
  elements.logoutButton.classList.toggle("hidden", !attendant);
  elements.welcomeOverlay.classList.remove("hidden");
  window.setTimeout(() => elements.attendantName.focus(), 0);
}

function setCurrentFilter(filter) {
  currentFilter = filter;
  localStorage.setItem(STORAGE_KEYS.filter, filter);
  document.querySelectorAll(".filter-chip").forEach((button) => {
    button.classList.toggle("active", button.dataset.filter === filter);
  });
  renderTickets();
}

function setConnectionStatus(connected) {
  elements.connectionLabel.classList.toggle("offline", !connected);
  elements.connectionLabel.lastChild.textContent = connected
    ? " Central conectada"
    : " Central indisponível";
}

async function refreshTicketList({ quiet = false } = {}) {
  if (ticketListInProgress) return;
  ticketListInProgress = true;
  try {
    tickets = await api("/api/tickets");
    setConnectionStatus(true);
    saveCache();
    renderTickets();
    if (activeProtocol) {
      const updated = tickets.find((ticket) => ticket.protocolo === activeProtocol);
      if (!updated) {
        clearSelection();
      } else if (activeTicket) {
        activeTicket = {
          ...activeTicket,
          ...updated,
          historico: activeTicket.historico || [],
          eventos: activeTicket.eventos || [],
        };
        renderActiveTicket(true);
      }
    }
  } catch (error) {
    console.error("Falha ao carregar atendimentos:", error);
    setConnectionStatus(false);
    renderTickets();
    if (!quiet) {
      showToast(tickets.length
        ? "Sem conexão com o bot. Exibindo os últimos dados salvos neste navegador."
        : error.message);
    }
  } finally {
    ticketListInProgress = false;
  }
}

async function refreshSectors({ quiet = false } = {}) {
  if (sectorsInProgress) return;
  sectorsInProgress = true;
  try {
    sectors = await api("/api/sectors");
    renderSectorOptions();
  } catch (error) {
    console.error("Falha ao carregar setores:", error);
    setConnectionStatus(false);
    if (!quiet) showToast(error.message);
  } finally {
    sectorsInProgress = false;
  }
}

async function loadData({ quiet = false } = {}) {
  await Promise.all([
    refreshTicketList({ quiet }),
    sectors.length ? Promise.resolve() : refreshSectors({ quiet }),
  ]);
  if (activeProtocol) await refreshTicketDetails(activeProtocol, true, quiet);
}

async function refreshTicketDetails(protocol, preserveScroll, quiet = true) {
  if (!protocol || requestInProgress) return;
  if (conversationRefresh) {
    if (conversationRefresh.protocol === protocol) return conversationRefresh.promise;
    await conversationRefresh.promise;
    if (activeProtocol !== protocol) return;
  }

  const promise = (async () => {
    try {
      const updated = await api(`/api/tickets/${encodeURIComponent(protocol)}`);
      if (activeProtocol !== protocol) return;
      activeTicket = updated;
      cachedConversations[protocol] = updated.historico || [];
      saveCache();
      setConnectionStatus(true);
      renderActiveTicket(preserveScroll);
    } catch (error) {
      console.error("Falha ao atualizar conversa:", error);
      setConnectionStatus(false);
      if (activeProtocol === protocol) {
        const cachedTicket = tickets.find((ticket) => ticket.protocolo === protocol);
        if (cachedTicket) {
          activeTicket = {
            ...cachedTicket,
            historico: cachedConversations[protocol] || [],
          };
          renderActiveTicket(preserveScroll);
        }
        if (!quiet) {
          showToast(cachedTicket
            ? "Sem conexão com o bot. Exibindo o histórico salvo neste navegador."
            : error.message);
        }
      }
    }
  })();
  conversationRefresh = { protocol, promise };
  try {
    await promise;
  } finally {
    if (conversationRefresh && conversationRefresh.promise === promise) conversationRefresh = null;
  }
}

function refreshActiveConversation() {
  if (activeProtocol) return refreshTicketDetails(activeProtocol, true);
}

function startRefreshTimers() {
  if (ticketListTimer) return;
  ticketListTimer = window.setInterval(() => refreshTicketList({ quiet: true }), 10_000);
  conversationTimer = window.setInterval(() => refreshActiveConversation(), 5_000);
}

function stopRefreshTimers() {
  window.clearInterval(ticketListTimer);
  window.clearInterval(conversationTimer);
  ticketListTimer = null;
  conversationTimer = null;
}

function renderTickets() {
  const query = elements.searchInput.value.trim().toLocaleLowerCase("pt-BR");
  const counts = {
    todos: tickets.length,
    aguardando: tickets.filter((ticket) => ticket.status === "aberto").length,
    atendimento: tickets.filter((ticket) => ticket.status === "em processo").length,
  };
  elements.totalCount.textContent = String(counts.todos);
  elements.countTodos.textContent = String(counts.todos);
  elements.countAguardando.textContent = String(counts.aguardando);
  elements.countAtendimento.textContent = String(counts.atendimento);

  const filtered = tickets.filter((ticket) => {
    if (currentFilter === "aguardando" && ticket.status !== "aberto") return false;
    if (currentFilter === "atendimento" && ticket.status !== "em processo") return false;
    if (currentFilter === "meus" && ticket.atendente !== attendant) return false;
    if (currentFilter === "finalizados" && ticket.status !== "fechado") return false;
    if (currentSector && ticket.setor !== currentSector) return false;
    const searchable = [
      ticket.cliente,
      ticket.telefone,
      ticket.protocolo,
      ticket.necessidade,
      ticket.setorNome,
      ticket.atendente,
      ticket.ultimaMensagem,
    ].join(" ").toLocaleLowerCase("pt-BR");
    return !query || searchable.includes(query);
  });

  elements.ticketList.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "empty-list";
    const icon = document.createElement("span");
    icon.className = "empty-list-icon";
    icon.textContent = query ? "⌕" : "○";
    const title = document.createElement("h3");
    title.textContent = query ? "Nenhum resultado" : "Nenhum atendimento por aqui";
    const message = document.createElement("p");
    message.textContent = query
      ? "Tente buscar por outro nome, telefone ou protocolo."
      : tickets.length
        ? "Não há conversas neste filtro."
        : "Os novos atendimentos recebidos pelo chatbot aparecerão nesta lista.";
    empty.append(icon, title, message);
    elements.ticketList.append(empty);
    return;
  }

  for (const ticket of filtered) elements.ticketList.append(createTicketCard(ticket));
}

function createTicketCard(ticket) {
  const button = document.createElement("button");
  button.type = "button";
  const lastInteraction = new Date(ticket.ultimaInteracao || ticket.inicio).getTime();
  const age = Date.now() - lastInteraction;
  const isRecent = Number.isFinite(lastInteraction) && age >= 0 && age <= 5 * 60 * 1000;
  button.className = `ticket-card${ticket.protocolo === activeProtocol ? " selected" : ""}${isRecent ? " recent" : ""}`;
  button.setAttribute("aria-label", `${ticket.cliente}, protocolo ${ticket.protocolo}`);

  const top = document.createElement("div");
  top.className = "ticket-top";
  const person = document.createElement("div");
  person.className = "ticket-person";
  const avatar = document.createElement("span");
  avatar.className = "avatar";
  avatar.textContent = initials(ticket.cliente);
  const name = document.createElement("strong");
  name.textContent = ticket.cliente || "Não informado";
  person.append(avatar, name);
  const time = document.createElement("span");
  time.className = "ticket-time";
  time.textContent = relativeTime(ticket.ultimaInteracao || ticket.inicio);
  time.title = `Última interação: ${formatDate(ticket.ultimaInteracao || ticket.inicio)}`;
  top.append(person, time);

  const preview = document.createElement("span");
  preview.className = "ticket-preview";
  preview.textContent = ticket.ultimaMensagem || `${ticket.setorNome || "Atendimento"} · ${ticket.necessidade || ""}`;

  const bottom = document.createElement("div");
  bottom.className = "ticket-bottom";
  const protocol = document.createElement("span");
  protocol.className = "ticket-protocol";
  protocol.textContent = `#${ticket.protocolo} · ${ticket.setorNome || "Setor não identificado"}${ticket.atendente ? ` · ${ticket.atendente}` : ""}`;
  protocol.title = protocol.textContent;
  const status = document.createElement("span");
  status.className = `mini-status ${statusClass(ticket.status)}`;
  status.textContent = statusLabel(ticket.status);
  bottom.append(protocol, status);
  button.append(top, preview, bottom);
  button.addEventListener("click", () => openTicket(ticket.protocolo));
  return button;
}

async function openTicket(protocol, { preserveScroll = false } = {}) {
  activeProtocol = protocol;
  renderTickets();
  elements.conversationEmpty.classList.add("hidden");
  elements.conversationContent.classList.remove("hidden");
  document.querySelector(".app-shell").classList.add("mobile-conversation");
  await refreshTicketDetails(protocol, preserveScroll, false);
}

function clearSelection() {
  activeProtocol = "";
  activeTicket = null;
  elements.conversationEmpty.classList.remove("hidden");
  elements.conversationContent.classList.add("hidden");
  document.querySelector(".app-shell").classList.remove("mobile-conversation");
  renderTickets();
}

function renderActiveTicket(preserveScroll = false) {
  if (!activeTicket) return;
  const oldScroll = elements.messageArea.scrollTop;
  const atBottom = elements.messageArea.scrollHeight - elements.messageArea.clientHeight - oldScroll < 80;
  const ticket = activeTicket;
  const assignedToMe = ticket.atendente === attendant && ticket.status === "em processo";
  const canManage = assignedToMe;
  elements.chatAvatar.textContent = initials(ticket.cliente);
  elements.chatName.textContent = ticket.cliente || "Não informado";
  elements.chatPhone.textContent = formatPhone(ticket.telefone);
  elements.chatProtocol.textContent = `#${ticket.protocolo}`;
  elements.chatStatus.className = `status-pill ${statusClass(ticket.status)}`;
  elements.chatStatus.textContent = statusLabel(ticket.status);
  elements.chatSector.textContent = ticket.setorNome || "Não identificado";
  elements.chatAssignee.textContent = ticket.atendente
    ? `Atendente: ${ticket.atendente}`
    : "Aguardando atendente";
  elements.assumeButton.classList.toggle("hidden", ticket.status !== "aberto");
  elements.assumeButton.disabled = ticket.status !== "aberto";

  elements.detailsAvatar.textContent = initials(ticket.cliente);
  elements.detailsName.textContent = ticket.cliente || "Não informado";
  elements.detailsPhone.textContent = formatPhone(ticket.telefone);
  elements.detailsProtocol.textContent = `#${ticket.protocolo}`;
  elements.detailsNeed.textContent = ticket.necessidade || "Atendimento geral";
  elements.detailsSector.textContent = ticket.setorNome || "Não identificado";
  elements.detailsStatus.textContent = statusLabel(ticket.status);
  elements.detailsAttendant.textContent = ticket.atendente || ticket.encerradoPor || "Não atribuído";
  elements.detailsOpened.textContent = formatDate(ticket.inicio);
  elements.copyProtocolButton.disabled = false;
  elements.copyPhoneButton.disabled = !ticket.telefone;
  elements.sectorSelect.disabled = !canManage;
  elements.transferButton.disabled = !canManage || !sectors.some((sector) => sector.available);
  elements.transferButton.title = canManage
    ? "Transferir para outro setor"
    : "Somente o atendente responsável pode transferir";
  elements.closeButton.disabled = !canManage;
  elements.closeButton.title = canManage
    ? "Encerrar atendimento"
    : "Somente o atendente responsável pode encerrar";
  elements.closeButton.classList.toggle("hidden", ticket.status === "fechado");
  elements.reopenButton.classList.toggle("hidden", ticket.status !== "fechado");

  elements.messageInput.disabled = !assignedToMe;
  elements.sendButton.disabled = !assignedToMe;
  elements.composerHint.textContent = ticket.status === "fechado"
    ? "Este atendimento foi finalizado."
    : assignedToMe
      ? `Respondendo como ${attendant}.`
      : ticket.atendente
        ? `Atendimento assumido por ${ticket.atendente}.`
        : "Assuma o atendimento para responder.";
  elements.sectorSelect.value = ticket.setor || "";
  renderMessages(ticket.historico || cachedConversations[ticket.protocolo] || []);
  if (!preserveScroll || atBottom) elements.messageArea.scrollTop = elements.messageArea.scrollHeight;
  else elements.messageArea.scrollTop = oldScroll;
  renderTickets();
}

function renderMessages(messages) {
  elements.messageArea.replaceChildren();
  if (!messages.length) {
    const empty = document.createElement("div");
    empty.className = "day-divider";
    empty.textContent = "Início do histórico disponível";
    elements.messageArea.append(empty);
    return;
  }
  const sorted = [...messages].sort((a, b) => new Date(a.data) - new Date(b.data));
  let previousDay = "";
  for (const message of sorted) {
    const date = new Date(message.data);
    const day = date.toLocaleDateString("pt-BR");
    if (day !== previousDay) {
      const divider = document.createElement("div");
      divider.className = "day-divider";
      divider.textContent = dayLabel(date);
      elements.messageArea.append(divider);
      previousDay = day;
    }
    if (message.origem === "evento" || message.origem === "sistema") {
      const event = document.createElement("div");
      event.className = "event-row";
      const text = document.createElement("span");
      text.textContent = `${message.texto}${message.remetente ? ` · ${message.remetente}` : ""} · ${formatTime(date)}`;
      event.append(text);
      elements.messageArea.append(event);
      continue;
    }

    const role = message.origem === "trabalhador" || message.origem === "cliente" || message.origem === "cliente_aguardando_assuncao"
      ? "customer"
      : message.origem === "atendente"
        ? "agent"
        : "bot";
    const row = document.createElement("div");
    row.className = `message-row ${role}`;
    const card = document.createElement("article");
    card.className = "message-card";
    const sender = document.createElement("span");
    sender.className = "message-sender";
    sender.textContent = role === "customer"
      ? "Trabalhador"
      : role === "agent"
        ? message.remetente || "Atendente"
        : "Assistente virtual";
    const content = document.createElement("p");
    content.className = "message-text";
    content.textContent = message.texto || "";
    const time = document.createElement("time");
    time.className = "message-meta";
    time.dateTime = date.toISOString();
    time.textContent = formatTime(date);
    card.append(sender, content, time);
    row.append(card);
    elements.messageArea.append(row);
  }
}

function renderSectorOptions() {
  const selected = elements.sectorSelect.value;
  elements.sectorSelect.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Selecione um setor";
  elements.sectorSelect.append(placeholder);
  for (const sector of sectors.filter((item) => item.available)) {
    const option = document.createElement("option");
    option.value = sector.key;
    option.textContent = sector.label;
    elements.sectorSelect.append(option);
  }
  if (selected) elements.sectorSelect.value = selected;

  const filterSelection = elements.sectorFilter.value || currentSector;
  elements.sectorFilter.replaceChildren();
  const allSectors = document.createElement("option");
  allSectors.value = "";
  allSectors.textContent = "Todos os setores";
  elements.sectorFilter.append(allSectors);
  for (const sector of sectors) {
    const option = document.createElement("option");
    option.value = sector.key;
    option.textContent = sector.label;
    elements.sectorFilter.append(option);
  }
  elements.sectorFilter.value = filterSelection;
  if (sectors.length && elements.sectorFilter.value !== filterSelection) {
    currentSector = "";
    localStorage.removeItem(STORAGE_KEYS.sector);
  }
  renderTickets();
}

async function performAction(action, body, successMessage) {
  if (!activeTicket || requestInProgress) return false;
  requestInProgress = true;
  try {
    const result = await api(`/api/tickets/${encodeURIComponent(activeTicket.protocolo)}${action ? `/${action}` : ""}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    activeTicket = result;
    cachedConversations[result.protocolo] = result.historico || [];
    saveCache();
    let listRefreshFailed = false;
    try {
      tickets = await api("/api/tickets");
    } catch (error) {
      console.error("A operação foi concluída, mas a lista não atualizou:", error);
      tickets = tickets.map((ticket) => ticket.protocolo === result.protocolo ? result : ticket);
      listRefreshFailed = true;
    }
    renderActiveTicket();
    showToast(listRefreshFailed
      ? `${successMessage} A lista será atualizada na próxima sincronização.`
      : successMessage, true);
    return true;
  } catch (error) {
    console.error(`Falha na ação ${action || "mensagem"}:`, error);
    showToast(error.message);
    return false;
  } finally {
    requestInProgress = false;
  }
}

function statusLabel(status) {
  return status === "em processo" ? "Em atendimento" : status === "fechado" ? "Finalizado" : "Aguardando";
}

function statusClass(status) {
  return status === "em processo" ? "status-active" : status === "fechado" ? "status-closed" : "status-open";
}

function relativeTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const difference = Math.max(0, Date.now() - date.getTime());
  if (difference < 60_000) return "agora";
  if (difference < 3_600_000) return `há ${Math.floor(difference / 60_000)} min`;
  if (difference < 86_400_000) return `há ${Math.floor(difference / 3_600_000)} h`;
  if (difference < 7 * 86_400_000) return `há ${Math.floor(difference / 86_400_000)} d`;
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function formatTime(date) {
  return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("pt-BR", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "—";
}

function dayLabel(date) {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Hoje";
  if (date.toDateString() === yesterday.toDateString()) return "Ontem";
  return date.toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" });
}

function formatPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 13 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.length === 12 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  return phone || "Telefone não informado";
}

function showToast(message, success = false) {
  const toast = document.createElement("div");
  toast.className = `toast${success ? " success" : ""}`;
  toast.textContent = message;
  elements.toastRegion.append(toast);
  window.setTimeout(() => toast.remove(), 4200);
}

async function canLeaveAttendant() {
  if (!attendant) return true;
  try {
    tickets = await api("/api/tickets");
    renderTickets();
  } catch (error) {
    console.error("Não foi possível verificar os atendimentos do usuário:", error);
    showToast("Não foi possível verificar seus atendimentos. Tente novamente antes de sair.");
    return false;
  }
  const owned = tickets.filter((ticket) => ticket.status === "em processo" && ticket.atendente === attendant);
  if (owned.length) {
    showToast(`Você ainda tem ${owned.length} atendimento(s) em andamento. Encerre ou transfira antes de alterar sua identificação ou sair.`);
    return false;
  }
  return true;
}

async function copyText(value, label) {
  if (!value) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      const input = document.createElement("textarea");
      input.value = value;
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.append(input);
      input.select();
      const copied = document.execCommand("copy");
      input.remove();
      if (!copied) throw new Error("O navegador não permitiu copiar o texto.");
    }
    showToast(`${label} copiado.`, true);
  } catch (error) {
    console.error(`Falha ao copiar ${label.toLocaleLowerCase("pt-BR")}:`, error);
    showToast(`Não foi possível copiar ${label.toLocaleLowerCase("pt-BR")}.`);
  }
}

elements.welcomeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = elements.attendantName.value.trim();
  if (!name) return;
  if (attendant && name !== attendant && !(await canLeaveAttendant())) return;
  saveAttendant(name);
  elements.welcomeOverlay.classList.add("hidden");
  document.querySelector(".app-shell").classList.remove("logged-out");
  await loadData({ quiet: true });
  startRefreshTimers();
});

elements.logoutButton.addEventListener("click", async () => {
  if (!(await canLeaveAttendant())) return;
  stopRefreshTimers();
  localStorage.removeItem(STORAGE_KEYS.attendant);
  attendant = "";
  clearSelection();
  elements.attendantLabel.textContent = "Atendente";
  elements.attendantInitials.textContent = "AT";
  document.querySelector(".app-shell").classList.add("logged-out");
  showWelcome();
});

elements.attendantButton.addEventListener("click", () => showWelcome(true));
document.querySelectorAll(".filter-chip").forEach((button) => {
  button.addEventListener("click", () => setCurrentFilter(button.dataset.filter));
});
elements.sectorFilter.addEventListener("change", () => {
  currentSector = elements.sectorFilter.value;
  if (currentSector) localStorage.setItem(STORAGE_KEYS.sector, currentSector);
  else localStorage.removeItem(STORAGE_KEYS.sector);
  renderTickets();
});
elements.searchInput.addEventListener("input", renderTickets);
elements.refreshButton.addEventListener("click", () => loadData());
elements.assumeButton.addEventListener("click", () => {
  performAction("assume", { atendente: attendant }, "Atendimento assumido.");
});
elements.closeButton.addEventListener("click", () => {
  if (window.confirm("Deseja encerrar este atendimento? O histórico será preservado.")) {
    performAction("close", { atendente: attendant }, "Atendimento encerrado.");
  }
});
elements.reopenButton.addEventListener("click", () => {
  performAction("reopen", { atendente: attendant }, "Atendimento reaberto.");
});
elements.transferButton.addEventListener("click", () => {
  if (!elements.sectorSelect.value) {
    showToast("Selecione um setor disponível para transferir.");
    return;
  }
  const destination = sectors.find((sector) => sector.key === elements.sectorSelect.value);
  if (!window.confirm(`Transferir este atendimento para ${destination.label}? A atribuição atual será removida e o ticket voltará à fila do setor.`)) return;
  performAction("transfer", { setor: elements.sectorSelect.value, atendente: attendant }, "Atendimento transferido.");
});
elements.copyProtocolButton.addEventListener("click", () => {
  if (activeTicket) copyText(`#${activeTicket.protocolo}`, "Protocolo");
});
elements.copyPhoneButton.addEventListener("click", () => {
  if (activeTicket) copyText(formatPhone(activeTicket.telefone), "Telefone");
});
elements.messageForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = elements.messageInput.value.trim();
  if (!text) return;
  const sent = await performAction("", { texto: text, atendente: attendant }, "Mensagem enviada.");
  if (sent) {
    elements.messageInput.value = "";
    elements.messageInput.style.height = "";
  }
});
elements.messageInput.addEventListener("input", () => {
  elements.messageInput.style.height = "auto";
  elements.messageInput.style.height = `${Math.min(elements.messageInput.scrollHeight, 120)}px`;
});
elements.messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    elements.messageForm.requestSubmit();
  }
});
elements.detailsToggle.addEventListener("click", () => {
  const shell = document.querySelector(".app-shell");
  if (window.matchMedia("(max-width: 1120px)").matches) {
    shell.classList.toggle("details-open");
  } else {
    document.querySelector(".workspace").classList.toggle("details-collapsed");
  }
});
elements.closeDetails.addEventListener("click", () => {
  document.querySelector(".app-shell").classList.remove("details-open");
});
elements.backToList.addEventListener("click", clearSelection);
document.addEventListener("keydown", (event) => {
  if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
    event.preventDefault();
    elements.searchInput.focus();
  }
});

readCache();
elements.attendantLabel.textContent = attendant || "Atendente";
elements.attendantInitials.textContent = initials(attendant);
document.querySelectorAll(".filter-chip").forEach((button) => {
  button.classList.toggle("active", button.dataset.filter === currentFilter);
});
renderTickets();
renderSectorOptions();
if (attendant) {
  elements.welcomeOverlay.classList.add("hidden");
  loadData({ quiet: true });
  startRefreshTimers();
} else {
  document.querySelector(".app-shell").classList.add("logged-out");
  showWelcome();
}
